import type { VideoFiles } from "../../application/media/video-files.ts";
import { startVideoFiles as mountVideoFiles } from "../../features/gallery/video-files.ts";
import type { VideoFileMount, VideoFilePorts } from "../../features/gallery/video-files-ports.ts";
import { owned } from "../../features/routing/owned.ts";
import { desktopVideo } from "./desktop-video.ts";
import { externalLinks } from "./ports/desktop.ts";
import { documentReader } from "./ports/document.ts";
import { notices } from "./ports/effects.ts";
import { ownership } from "./ports/saving.ts";
import { sharedMedia } from "./ports/shared-media.ts";
import { openGalleryOverlay } from "../../features/gallery/overlay.ts";
import { sharedMediaLink } from "../../features/common/gallery.ts";
import type { VideoLink } from "../../core/document/gallery.ts";

const owner = owned<VideoFileMount>();

function running(): VideoFileMount {
  const current = owner.owner();
  if (!current) throw new Error("The session video files are not mounted yet");
  return current;
}

export const videoFiles: VideoFiles = {
  movedPath: (path) => running().movedPath(path),
  grant: (file, link) => running().grant(file, link),
  record: (file, link, scope) => running().record(file, link, scope),
  has: (link, scope) => running().has(link, scope),
  url: (link, scope) => running().url(link, scope),
  releaseUrls: () => running().releaseUrls(),
  openFile: (link) => running().openFile(link),
  openGallery: (rowId, slot, key) => running().openGallery(rowId, slot, key),
  bundle: (link, job, onProgress) => running().bundle(link, job, onProgress),
  move: (link, job, onProgress) => running().move(link, job, onProgress),
  cancelBundle: (job) => running().cancelBundle(job)
};

function openShared(link: VideoLink, rowId: string, slot: number): boolean {
  if (!sharedMedia.active()) return false;
  const request = sharedMedia.request();
  const file = sharedMediaLink(link);
  if (!request || !file) {
    openGalleryOverlay(rowId, slot);
    return true;
  }
  const context = ownership.capture();
  void request("open", [file]).catch(() => ({ outcome: "failed" } as const)).then(result => {
    if (!ownership.stillOwns(context)) return;
    if (result.outcome === "missing") openGalleryOverlay(rowId, slot);
    if (result.outcome === "failed") notices.show("Could not open the file.", "warn");
  });
  return true;
}

export function mountVideoFilesFeature(): VideoFileMount {
  return owner.replace(() => {
    const ports: VideoFilePorts = { document: documentReader, notices, desktop: desktopVideo, externalLinks, openShared };
    return mountVideoFiles(ports);
  });
}

export const stopVideoFilesFeature = owner.stop;
