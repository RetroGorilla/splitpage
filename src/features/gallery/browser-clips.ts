import { locatedVideoKey, videoLinkKey } from "../../core/document/gallery.ts";
import type { BrowserClipScope } from "../../application/media/video-files.ts";
import type { VideoLink, VideoLocation } from "../../core/document/gallery.ts";

interface BrowserClip {
  readonly file: File;
  readonly key: string;
  readonly scope: BrowserClipScope;
  readonly location: VideoLocation | undefined;
  readonly duration: number | undefined;
  readonly frame: string | undefined;
}

// why: clips are compared under one name and size, so only the time and a first frame can set two of them apart
function sameFile(a: BrowserClip, b: BrowserClip): boolean {
  return a.file === b.file || (a.file.lastModified === b.file.lastModified && (!a.frame || !b.frame || a.frame === b.frame));
}

function oneFile(clips: readonly BrowserClip[]): boolean {
  return clips.every(a => clips.every(b => sameFile(a, b)));
}

function newest(clips: readonly BrowserClip[]): File | null {
  return clips.at(-1)?.file ?? null;
}

export function createBrowserClips() {
  let clips: BrowserClip[] = [];
  return {
    add(file: File, link: VideoLink, scope: BrowserClipScope, frame: string | undefined): void {
      const added = { file, key: videoLinkKey(link), scope, location: link.location, duration: link.duration, frame };
      clips = clips.filter(c => c.key !== added.key || c.scope.rowId !== scope.rowId || !sameFile(c, added));
      clips.push(added);
    },
    find(link: VideoLink, scope: BrowserClipScope): File | null {
      const key = videoLinkKey(link);
      const named = clips.filter(c => c.key === key);
      // why: only drops counted for this location; a path names one place, a bundled name also matches in other scripts
      if (link.location) {
        const place = locatedVideoKey(link);
        return newest(named.filter(c => c.location && locatedVideoKey({ ...link, location: c.location }) === place));
      }
      // why: the browser cannot read an earlier drop once its file has moved, so one file plays from its latest drop
      if (oneFile(named)) return newest(named);
      const framed = named.filter(c => scope.posterSha && c.scope.posterSha === scope.posterSha &&
        (!c.duration || !link.duration || c.duration === link.duration));
      if (framed.length && oneFile(framed)) return newest(framed);
      const own = (from: readonly BrowserClip[]) => newest(from.filter(c => c.scope.rowId === scope.rowId));
      return framed.length ? own(framed) ?? newest(framed) : own(named);
    },
    forget(path: string): void { clips = clips.filter(c => c.location?.kind !== "path" || c.location.path !== path); },
    clear(): void { clips = []; }
  };
}
