import { videoLinkKey } from "../../core/document/gallery.ts";
import type { BrowserClipScope } from "../../application/media/video-files.ts";
import type { VideoLink } from "../../core/document/gallery.ts";

interface BrowserClip {
  readonly file: File;
  readonly key: string;
  readonly docId: string | undefined;
  readonly scope: BrowserClipScope;
  readonly path: string | undefined;
  readonly duration: number | undefined;
}

// why: clips are compared under one name and size, so only the time and a first frame can set two of them apart
function sameFile(a: BrowserClip, b: BrowserClip): boolean {
  const x = a.scope.posterSha, y = b.scope.posterSha;
  return a.file === b.file || (a.file.lastModified === b.file.lastModified && (!x || !y || x === y));
}

function oneFile(clips: readonly BrowserClip[]): boolean {
  return clips.every(a => clips.every(b => sameFile(a, b)));
}

export function createBrowserClips() {
  let clips: BrowserClip[] = [];
  return {
    add(file: File, link: VideoLink, docId: string | undefined, scope: BrowserClipScope): void {
      const path = link.location?.kind === "path" ? link.location.path : undefined;
      const added = { file, key: videoLinkKey(link), docId, scope, path, duration: link.duration };
      clips = clips.filter(c => c.key !== added.key || c.docId !== docId || c.scope.rowId !== scope.rowId || !sameFile(c, added));
      clips.push(added);
    },
    // why: which file is meant is asked only when different files share the name and size
    find(link: VideoLink, docId: string | undefined, scope: BrowserClipScope): File | null {
      const key = videoLinkKey(link);
      const named = clips.filter(c => c.key === key);
      const own = (c: BrowserClip) => c.docId === docId && c.scope.rowId === scope.rowId;
      const framed = named.filter(c => scope.posterSha && c.scope.posterSha === scope.posterSha &&
        (!c.duration || !link.duration || c.duration === link.duration));
      const fits = oneFile(named) || !framed.length ? named : framed;
      const best = fits.filter(own).pop() ?? (oneFile(fits) ? fits.at(-1) : undefined);
      return best?.file ?? null;
    },
    forget(path: string): void { clips = clips.filter(c => c.path !== path); },
    clear(): void { clips = []; }
  };
}
