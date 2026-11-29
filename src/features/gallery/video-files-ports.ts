import type { ExternalLinks } from "../../application/desktop-presence.ts";
import type { NoticePort } from "../../application/effects/ports.ts";
import type { DesktopVideo } from "../../application/media/desktop-video.ts";
import type { VideoFiles } from "../../application/media/video-files.ts";
import type { DocumentReader } from "../../application/session/document-reader.ts";
import type { VideoLink } from "../../core/document/gallery.ts";

export interface VideoFilePorts {
  readonly document: Pick<DocumentReader, "current" | "read" | "onReplaced">;
  readonly notices: Pick<NoticePort, "show">;
  readonly desktop: Pick<DesktopVideo, "grant" | "opens" | "open" | "openPath" | "openBundled" | "bundle" | "move" | "cancelBundle">;
  readonly externalLinks: ExternalLinks;
  readonly openShared: (link: VideoLink, rowId: string, slot: number) => boolean;
}

export interface VideoFileMount extends VideoFiles {
  readonly dispose: () => void;
}
