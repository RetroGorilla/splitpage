import type { VideoLink } from "../../core/document/gallery.ts";
import type { BundleProgressListener, DesktopBundleCopy, DesktopBundleMove } from "./desktop-video.ts";

export interface VideoPosterFrame {
  readonly dataUrl: string;
  readonly duration: number;
}

export interface BrowserClipScope {
  readonly rowId: string;
  readonly posterSha?: string | undefined;
}

export interface VideoFiles {
  readonly movedPath: (path: string) => void;
  readonly grant: (file: unknown, link: VideoLink) => void;
  readonly record: (file: unknown, link: VideoLink, scope: BrowserClipScope) => void;
  readonly has: (link: VideoLink | null | undefined, scope?: BrowserClipScope) => boolean;
  readonly url: (link: VideoLink, scope?: BrowserClipScope) => string | null;
  readonly releaseUrls: () => void;
  readonly openFile: (link: VideoLink) => void;
  readonly openGallery: (rowId: string, slot: number, key: unknown) => void;
  readonly bundle: (link: VideoLink, job: string, onProgress: BundleProgressListener) => Promise<DesktopBundleCopy>;
  readonly move: (link: VideoLink, job: string, onProgress: BundleProgressListener) => Promise<DesktopBundleMove>;
  readonly cancelBundle: (job: string) => void;
}
