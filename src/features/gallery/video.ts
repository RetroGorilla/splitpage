import { rowIndexOf } from "../../core/document/rows.ts";
import { sameScript } from "../../application/session/operation.ts";
import { fetchVideoThumbnail, parseThumbnailLink, parseVideoLink, playerUrl, videoRef } from "../../../shared/video-embed.ts";
import { galleryAtAddLimit, normalizeVideoLink, rowSlots, setVideoThumbnail, videoLinkKey } from "../../core/document/gallery.ts";
import { slotPoster } from "../common/gallery.ts";
import { exposeTestHook } from "../common/test-hooks.ts";
import { startVideoBundles, touchesGallery } from "./video-bundles.ts";

import type { GalleryVideoMount, GalleryVideoPorts } from "./ports.ts";
import type { VideoLink } from "../../core/document/gallery.ts";
import type { DesktopVideoThumbnail } from "../../application/media/desktop-video.ts";
import type { UndoEntry } from "../../application/editing/undo/history.ts";

interface VideoTestSettings {
  fetch: typeof fetch | null;
  bases: object | null;
  protocol: string | null;
}

function noRemote() {
  return !!(window as Window & { __splitpageNoRemote?: boolean }).__splitpageNoRemote;
}

function trimLetterbox(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  return new Promise<Uint8Array>(function (resolve) {
    let url: string;
    try { url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime })); } catch (e) { resolve(bytes); return; }
    const img = new Image();
    function done(out: Uint8Array | null) { try { URL.revokeObjectURL(url); } catch (e) { } resolve(out || bytes); }
    img.onerror = function () { done(null); };
    img.onload = function () {
      try {
        const w = img.naturalWidth, h = img.naturalHeight;
        const band = Math.round((h - w * 9 / 16) / 2);
        if (!w || !h || Math.abs(w * 3 - h * 4) > 4 || band < 16) { done(null); return; }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        const g = c.getContext("2d", { willReadFrequently: true });
        (g as CanvasRenderingContext2D).drawImage(img, 0, 0);
        const top = (g as CanvasRenderingContext2D).getImageData(0, 0, w, band - 8).data, bottom = (g as CanvasRenderingContext2D).getImageData(0, h - band + 8, w, band - 8).data;
        if (!allDark(top) || !allDark(bottom)) { done(null); return; }
        const out = document.createElement("canvas");
        out.width = w; out.height = h - band * 2;
        (out.getContext("2d") as CanvasRenderingContext2D).drawImage(c, 0, band, w, out.height, 0, 0, w, out.height);
        out.toBlob(function (blob) {
          if (!blob) { done(null); return; }
          blob.arrayBuffer().then(function (buf) { done(new Uint8Array(buf)); }, function () { done(null); });
        }, "image/jpeg", 0.88);
      } catch (e) { done(null); }
    };
    img.src = url;
  });
}

function allDark(px: Uint8ClampedArray) {
  let light = 0;
  for (let i = 0; i < px.length; i += 4) {
    if ((px[i] as number) > 28 || (px[i + 1] as number) > 28 || (px[i + 2] as number) > 28) light++;
  }
  return light <= (px.length / 4) * 0.01;
}

export function startGalleryVideo(ports: GalleryVideoPorts): GalleryVideoMount {
  const testHooks: VideoTestSettings = { fetch: null, bases: null, protocol: null };
  const bundles = startVideoBundles(ports.bundles);

  function embedRefusal(v: unknown) {
    if (!v) return "";
    const protocol = testHooks.protocol || location.protocol;
    if ((v as { host?: unknown }).host === "youtube" && (protocol === "file:" || protocol === "data:")) {
      return "YouTube won’t play in a copy of Splitpage opened from a file.";
    }
    return "";
  }

  function playerSrc(v: unknown) {
    const real = playerUrl(v, testHooks.bases);
    if (!real) return null;
    return { src: noRemote() && !testHooks.bases ? "about:blank" : real, real: real };
  }

  function thumbnailSource(href: unknown) {
    const v = parseThumbnailLink(href);
    // why: Dropbox sends its pictures without CORS headers, so only the desktop app can read them.
    return v && (v.host !== "dropbox" || ports.desktop.present()) ? v : null;
  }

  function fetchThumbnailRecord(href: string) {
    const v = thumbnailSource(href);
    if (!v) return Promise.resolve(null);
    let got: Promise<DesktopVideoThumbnail | null> | null;
    if (ports.desktop.present()) {
      try { got = ports.desktop.thumbnail(v.host, videoRef(v) as string); } catch (e) { return Promise.resolve(null); }
      if (!got) return Promise.resolve(null);
    } else {
      const f = testHooks.fetch || (noRemote() ? null : (typeof fetch === "function" ? fetch.bind(window) : null));
      if (!f) return Promise.resolve(null);
      got = fetchVideoThumbnail(v, { fetch: f, bases: testHooks.bases });
    }
    return got.then(function (res) {
      if (!res || !res.ok || !res.bytes) return null;
      const bytes = res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes);
      return (v.host === "youtube" ? trimLetterbox(bytes, res.mime || "image/jpeg") : Promise.resolve(bytes)).then(function (b) {
        const rec = ports.pictures.intern(b) || ports.pictures.intern(bytes);
        return rec ? ports.pictures.store(rec) : null;
      });
    }).then(null, function () { return null; });
  }

  function slotsWithThumbnailRoom(rowId: string | null) {
    return ports.document.read(function (doc) {
      const idx = doc ? rowIndexOf(doc, rowId) : -1;
      const slots = doc && idx !== -1 ? rowSlots(doc.rows[idx]) : [];
      return galleryAtAddLimit(slots) ? [] : slots;
    });
  }

  function thumbnailsAfterPaste(rowId: string | null, hrefs: readonly unknown[] | null | undefined, entry: unknown) {
    if (!hrefs?.length || !ports.thumbnailsAllowed() || !slotsWithThumbnailRoom(rowId).length) return;
    const ctx = ports.ownership.capture();
    hrefs.forEach(function (href) {
      const link = normalizeVideoLink({ href: href });
      if (!link || !thumbnailSource(link.href)) return;
      const key = videoLinkKey(link);
      fetchThumbnailRecord(link.href as string).then(function (rec) {
        if (!rec || !sameScript(ports.ownership, ctx) || ports.document.read(function (doc) { return rowIndexOf(doc, rowId); }) === -1) return;
        ports.undo.fold(entry as UndoEntry | null | undefined, touchesGallery(rowId), function (state) {
          const row = state.rows.find(function (r) { return r.id === rowId; });
          return !!row && setVideoThumbnail(row, key, rec);
        });
      });
    });
  }

  const failedKeys = new Set<string>();
  const inFlightKeys = new Set<string>();

  function thumbnailsOnBeatClick(rowId: string | null) { fetchMissing(rowId, true); }

  // why: a video still processing on its host can fail right after a paste, so a later click must ask again.
  function thumbnailsAfterSharedPaste(rowId: string) { fetchMissing(rowId, false); }

  function fetchMissing(rowId: string | null, clicked: boolean) {
    if (!rowId || !ports.thumbnailsAllowed() || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
    const wanted: VideoLink[] = [];
    slotsWithThumbnailRoom(rowId).forEach(function (slot) {
      const poster = slotPoster(slot);
      if (!poster || !poster.href || slot.ref || slot.dataUrl || !thumbnailSource(poster.href)) return;
      const key = videoLinkKey(poster);
      if ((clicked && failedKeys.has(key)) || inFlightKeys.has(rowId + "\n" + key)) return;
      inFlightKeys.add(rowId + "\n" + key);
      wanted.push(poster);
    });
    if (!wanted.length) return;
    const ctx = ports.ownership.capture();
    wanted.forEach(function (link) {
      const key = videoLinkKey(link);
      fetchThumbnailRecord(link.href as string).then(function (rec) {
        inFlightKeys.delete(rowId + "\n" + key);
        if (!rec) { if (clicked) failedKeys.add(key); return; }
        if (!sameScript(ports.ownership, ctx)) return;
        if (ports.cells.editGallery(rowId, "Thumbnail added", function (row) { return setVideoThumbnail(row, key, rec); }).changed) ports.viewer.refresh();
      });
    });
  }

  let withdrawHook: (() => void) | null = null;
  exposeTestHook("__videoTest", function () { return {
    setFetch: function (fn: unknown) { testHooks.fetch = typeof fn === "function" ? fn as typeof fetch : null; },
    setBases: function (b: unknown) { testHooks.bases = b && typeof b === "object" ? b : null; },
    setProtocol: function (p: unknown) { testHooks.protocol = typeof p === "string" ? p : null; },
    fetchThumbnail: fetchThumbnailRecord,
    parse: parseVideoLink
  }; }, function (withdraw) { withdrawHook = withdraw; });

  return {
    embedRefusal: embedRefusal,
    playerSrc: playerSrc,
    thumbnailsAllowed: ports.thumbnailsAllowed,
    canFetchThumbnail: function (href) { return thumbnailSource(href) !== null; },
    fetchThumbnail: fetchThumbnailRecord,
    thumbnailsAfterPaste: thumbnailsAfterPaste,
    thumbnailsAfterSharedPaste: thumbnailsAfterSharedPaste,
    thumbnailsOnBeatClick: thumbnailsOnBeatClick,
    offerAfterDrop: bundles.offerAfterDrop,
    createBundle: bundles.createBundle,
    beginSave: bundles.beginSave,
    exportPlan: bundles.exportPlan,
    exportWithFiles: bundles.exportWithFiles,
    dispose: function () {
      bundles.dispose();
      if (withdrawHook) withdrawHook();
    }
  };
}
