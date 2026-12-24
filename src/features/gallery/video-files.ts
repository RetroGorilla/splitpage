import { rowIndexOf } from "../../core/document/rows.ts";
import { safeHref } from "../../core/document/text-policy.ts";
import { isOtherFileLink, locatedVideoKey, normalizeVideoLink, rowSlots, slotOriginal, videoLinkKey } from "../../core/document/gallery.ts";
import { createBrowserClips } from "./browser-clips.ts";
import type { BundleProgressListener, DesktopBundleCopy, DesktopBundleMove, DesktopVideoResult } from "../../application/media/desktop-video.ts";
import type { BrowserClipScope } from "../../application/media/video-files.ts";
import type { DocumentView } from "../../application/session/document-session.ts";
import type { VideoLink } from "../../core/document/gallery.ts";
import type { VideoFileMount, VideoFilePorts } from "./video-files-ports.ts";

export function startVideoFiles(ports: VideoFilePorts): VideoFileMount {
  let disposed = false;
  let videoFileTokens: Record<string, string> = {};
  let sessionVideoFiles: Record<string, unknown> = {};
  let pendingGrants: Record<string, Promise<string | null>> = {};
  let sessionVideoPaths: Record<string, string> = {};
  const sessionVideoUrls: Record<string, string> = {};
  const browserClips = createBrowserClips();
  const clipUrls = new Map<File, string>();

  function grantVideoFile(file: unknown, link: VideoLink): void {
    if (disposed) return;
    const l = normalizeVideoLink(link) || link;
    // why: a link that names where its file is may use only a grant from that place; one without keeps name-and-size
    const keys = l.location ? [videoLinkKey(l), locatedVideoKey(l)] : [videoLinkKey(l)];
    keys.forEach((key) => {
      if (l.location?.kind === "path") sessionVideoPaths[key] = l.location.path;
      else Reflect.deleteProperty(sessionVideoPaths, key);
    });
    if (file && typeof (file as { size?: unknown }).size === "number") {
      keys.forEach(function (key) {
        if (sessionVideoUrls[key] && sessionVideoFiles[key] !== file) {
          try { URL.revokeObjectURL(sessionVideoUrls[key]); } catch (e) { }
          Reflect.deleteProperty(sessionVideoUrls, key);
        }
        sessionVideoFiles[key] = file;
      });
    }
    const granting = ports.desktop.grant(file);
    if (granting === null) return;
    const settled = Promise.resolve(granting).then(function (token: string | null) {
      if (disposed) return null;
      if (typeof token === "string" && token) keys.forEach(function (key) { if (pendingGrants[key] === settled) videoFileTokens[key] = token; });
      return typeof token === "string" && token ? token : null;
    }, function () { return null; });
    keys.forEach(function (key) { pendingGrants[key] = settled; });
  }

  function recordClip(file: unknown, link: VideoLink, scope: BrowserClipScope): void {
    if (disposed) return;
    const l = normalizeVideoLink(link) || link;
    const key = videoLinkKey(l);
    const row = ports.document.current()?.rows.find((r) => r.id === scope.rowId);
    const slot = l.location ? undefined : rowSlots(row).find((s) => s.links.some((x) => x.poster && videoLinkKey(x) === key));
    // why: a file dropped where its name and size are already linked leaves that link's first frame and length as they were
    const had = slot?.links.find((x) => videoLinkKey(x) === key);
    const kept = had?.duration ?? l.duration;
    // why: the browser has no path for a drop, so it counts for the place the link it lands on already names
    const location = l.location ?? (ports.desktop.opens() ? undefined : had?.location);
    browserClips.add(file as File, { ...l, ...(kept ? { duration: kept } : {}), ...(location ? { location } : {}) },
      { rowId: scope.rowId, posterSha: slotOriginal(slot)?.sha256 ?? scope.posterSha }, scope.posterSha);
  }

  function bundleVideoFile(link: VideoLink, job: string, onProgress: BundleProgressListener): Promise<DesktopBundleCopy> {
    if (disposed) return Promise.resolve({ ok: false, code: "UNAVAILABLE" });
    const key = locatedVideoKey(link);
    const waiting = videoFileTokens[key] ? Promise.resolve(videoFileTokens[key] as string) : (pendingGrants[key] || Promise.resolve(null));
    return waiting.then(function (token): Promise<DesktopBundleCopy> | DesktopBundleCopy {
      if (disposed || !token) return { ok: false, code: "UNKNOWN" };
      return Promise.resolve(ports.desktop.bundle(token, job, onProgress)).then(function (res): DesktopBundleCopy {
        if (!res) return { ok: false, code: "UNAVAILABLE" };
        if (res.ok && !disposed && sessionVideoFiles[key]) {
          sessionVideoFiles[locatedVideoKey(Object.assign({}, link, { location: { kind: "bundled", name: res.name } }))] = sessionVideoFiles[key];
        }
        return res;
      });
    }).then(null, function (): DesktopBundleCopy { return { ok: false, code: "FAILED" }; });
  }

  function forgetToken(token: string): void {
    Object.keys(videoFileTokens).forEach(function (key) {
      if (videoFileTokens[key] !== token) return;
      Reflect.deleteProperty(videoFileTokens, key);
      Reflect.deleteProperty(pendingGrants, key);
    });
  }

  function movedPath(path: string): void {
    if (disposed) return;
    browserClips.forget(path);
    const keys = Object.keys(sessionVideoPaths).filter((key) => sessionVideoPaths[key] === path);
    keys.forEach((key) => {
      if (sessionVideoUrls[key]) { try { URL.revokeObjectURL(sessionVideoUrls[key] as string); } catch { } }
      Reflect.deleteProperty(sessionVideoUrls, key);
      Reflect.deleteProperty(sessionVideoFiles, key);
      Reflect.deleteProperty(sessionVideoPaths, key);
      Reflect.deleteProperty(videoFileTokens, key);
      Reflect.deleteProperty(pendingGrants, key);
    });
  }

  function moveVideoFile(link: VideoLink, job: string, onProgress: BundleProgressListener): Promise<DesktopBundleMove> {
    if (disposed) return Promise.resolve({ ok: false, code: "UNAVAILABLE" });
    const key = locatedVideoKey(link);
    const waiting = videoFileTokens[key] ? Promise.resolve(videoFileTokens[key] as string) : (pendingGrants[key] || Promise.resolve(null));
    return waiting.then(function (token): Promise<DesktopBundleMove> | DesktopBundleMove {
      if (disposed || !token) return { ok: false, code: "UNKNOWN" };
      return Promise.resolve(ports.desktop.move(token, job, onProgress)).then(function (res): DesktopBundleMove {
        if (!res) return { ok: false, code: "UNAVAILABLE" };
        if (!res.ok || disposed) return res;
        if (res.outcome !== "moved") {
          if (sessionVideoFiles[key]) sessionVideoFiles[locatedVideoKey(Object.assign({}, link, { location: { kind: "bundled", name: res.name } }))] = sessionVideoFiles[key];
          return res;
        }
        // why: main dropped the grant with the original, and the dropped file no longer reads from where it was
        forgetToken(token);
        if (sessionVideoUrls[key]) { try { URL.revokeObjectURL(sessionVideoUrls[key]); } catch (e) { } }
        Reflect.deleteProperty(sessionVideoUrls, key);
        Reflect.deleteProperty(sessionVideoFiles, key);
        return res;
      });
    }).then(null, function (): DesktopBundleMove { return { ok: false, code: "FAILED" }; });
  }

  function browserClip(link: VideoLink, scope: BrowserClipScope): File | null {
    return disposed || link.href ? null : browserClips.find(link, scope);
  }

  // why: in the desktop app the same name in another folder is another file, so only the browser asks the drops
  function playsFromDrops(link: VideoLink): boolean {
    return !link.location || !ports.desktop.opens();
  }

  function hasSessionVideo(link: VideoLink | null | undefined, scope?: BrowserClipScope): boolean {
    if (link && scope && playsFromDrops(link)) return !!browserClip(link, scope);
    return !!(!disposed && link && !link.href && sessionVideoFiles[locatedVideoKey(link)]);
  }

  function sessionVideoUrl(link: VideoLink, scope?: BrowserClipScope): string | null {
    if (scope && playsFromDrops(link)) {
      const clip = browserClip(link, scope);
      if (!clip) return null;
      let url = clipUrls.get(clip);
      if (!url) {
        try { url = URL.createObjectURL(clip); } catch (e) { return null; }
        clipUrls.set(clip, url);
      }
      return url;
    }
    if (!hasSessionVideo(link)) return null;
    const key = locatedVideoKey(link);
    if (!sessionVideoUrls[key]) {
      try { sessionVideoUrls[key] = URL.createObjectURL(sessionVideoFiles[key] as Blob); } catch (e) { return null; }
    }
    return sessionVideoUrls[key];
  }

  function releaseSessionVideoUrls(): void {
    Object.keys(sessionVideoUrls).forEach(function (key) {
      try { URL.revokeObjectURL(sessionVideoUrls[key] as string); } catch (e) { }
      Reflect.deleteProperty(sessionVideoUrls, key);
    });
    clipUrls.forEach(function (url) { try { URL.revokeObjectURL(url); } catch (e) { } });
    clipUrls.clear();
  }

  function openVideoFile(link: VideoLink): void {
    if (disposed) return;
    const other = isOtherFileLink(link);
    const name = link.name || (other ? "that file" : "that video");
    if (!ports.desktop.opens()) {
      ports.notices.show("“" + name + "” is a" + (other ? " file" : " video file") + " on the computer it was added from — only its name is kept here. " +
        "Open it from there, or in the Splitpage desktop app.", "warn", true);
      return;
    }
    const token = videoFileTokens[locatedVideoKey(link)];
    const stored = link.location && link.location.kind === "path" ? link.location.path : "";
    const bundled = link.location && link.location.kind === "bundled" ? link.location.name : "";
    if (!token && !stored && !bundled) {
      ports.notices.show("Splitpage only opens a" + (other ? " file" : " video file") + " you dropped or pasted in since it started — " +
        "drop “" + name + "” onto this beat again to open it from here.", "warn", true);
      return;
    }
    const opening = token ? ports.desktop.open(token) : bundled ? ports.desktop.openBundled(bundled) : ports.desktop.openPath(stored, link.size);
    Promise.resolve(opening).then(function (res: DesktopVideoResult | null) {
      if (disposed) return;
      if (res && res.ok) return;
      ports.notices.show("Could not open “" + name + "”" + (res && res.code === "GONE" ? " — it is no longer where it was." : "."), "error");
    }, function () { if (!disposed) ports.notices.show("Could not open “" + name + "”.", "error"); });
  }

  function openGalleryLink(rowId: string, slot: number, key: unknown): void {
    if (disposed) return;
    const idx = ports.document.read(function (doc: DocumentView | null) { return rowIndexOf(doc, rowId); });
    if (idx === -1) return;
    const s = rowSlots((ports.document.current() as { rows: readonly unknown[] }).rows[idx])[slot];
    const link = s && s.links.filter(function (l: VideoLink) { return videoLinkKey(l) === key; })[0];
    if (!link) return;
    if (link.href) {
      const href = safeHref(link.href);
      if (!href || !/^https?:\/\//i.test(href)) return;
      if (ports.externalLinks.available()) { ports.externalLinks.open(href); return; }
      const win = window.open(href, "_blank", "noopener");
      if (win) win.opener = null;
      return;
    }
    if (!ports.openShared(link, rowId, slot)) openVideoFile(link);
  }

  const off = ports.document.onReplaced(releaseSessionVideoUrls);
  return {
    movedPath,
    grant: grantVideoFile, record: recordClip, has: hasSessionVideo, url: sessionVideoUrl,
    releaseUrls: releaseSessionVideoUrls, openFile: openVideoFile, openGallery: openGalleryLink,
    bundle: bundleVideoFile,
    move: moveVideoFile,
    cancelBundle: function (job: string): void { if (!disposed) ports.desktop.cancelBundle(job); },
    dispose: function (): void {
      if (disposed) return;
      disposed = true;
      off();
      releaseSessionVideoUrls();
      sessionVideoFiles = {};
      browserClips.clear();
      videoFileTokens = {};
      pendingGrants = {};
      sessionVideoPaths = {};
    }
  };
}
