"use strict";
/* global URL, AbortController, setTimeout, clearTimeout, TextDecoder */

import * as blobPolicy from "./blob-policy.ts";
import { ATTACHABLE_FILE, VIDEO_FILE_EXT, bundleFolderName, bundledNameProblem, hasControlCharacter, videoPathProblem } from "./video-path.ts";
import type { VideoPathStyle } from "./video-path.ts";

type VideoEmbedReference = { host: "youtube" | "vimeo"; id: string; hash?: string; start?: number };
type VideoThumbnailReference = VideoEmbedReference | { host: "dropbox"; id: string; key: string };
type VideoEmbedFields = Partial<Record<keyof VideoEmbedReference, unknown>>;
type VideoEmbedResponse = Pick<Response, "status" | "headers" | "body" | "arrayBuffer">;
type VideoEmbedFetch = (url: string, init: RequestInit) => VideoEmbedResponse | PromiseLike<VideoEmbedResponse>;
type VideoEmbedOptions = { fetch?: VideoEmbedFetch | null; bases?: object | null | undefined; timeoutMs?: number };
type VideoEmbedThumbnail = { ok: false; code: string } | {
  ok: true; bytes: Uint8Array; mime: NonNullable<ReturnType<typeof blobPolicy.sniffImageMime>>;
};
type VideoEmbedRequestCode = "NETWORK" | "REDIRECT" | "NOT_FOUND" | "REFUSED" | "TIMEOUT" | `HTTP_${string}`;
type VideoEmbedRequestResult = { code: VideoEmbedRequestCode; location?: string | null; res?: undefined } | { code?: undefined; res: VideoEmbedResponse };

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_ID_RE = /^[0-9]{1,12}$/;
const VIMEO_HASH_RE = /^[0-9a-f]{6,32}$/;
const DROPBOX_PART_RE = /^[a-z0-9]{10,64}$/;
const VIDEO_REF_RE = /^(?:[A-Za-z0-9_-]{11}|[0-9]{1,12}(?::[0-9a-f]{6,32})?|[a-z0-9]{10,64}:[a-z0-9]{10,64})$/;

const THUMB_MAX_BYTES = 1024 * 1024;
const THUMB_MIMES = ["image/jpeg", "image/png", "image/webp"];
const OEMBED_MAX_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 8000;

const VIDEO_HOSTS = {
  youtubePlayer: "https://www.youtube-nocookie.com",
  youtubeThumbs: "https://i.ytimg.com",
  vimeoPlayer: "https://player.vimeo.com",
  vimeoOembed: "https://vimeo.com",
  vimeoThumbs: "https://i.vimeocdn.com",
  dropbox: "https://www.dropbox.com",
  dropboxThumbs: "https://previews.dropboxusercontent.com"
};

const PLAYER_ORIGINS = [VIDEO_HOSTS.youtubePlayer, VIDEO_HOSTS.vimeoPlayer];

const YOUTUBE_HOST_RE = /^(?:www\.|m\.|music\.)?youtube\.com$|^(?:www\.)?youtube-nocookie\.com$/i;
const VIMEO_HOST_RE = /^(?:www\.)?vimeo\.com$/i;
const DROPBOX_HOST_RE = /^(?:(?:www\.|dl\.)?dropbox\.com|dl\.dropboxusercontent\.com)$/i;

function parseStart(v: unknown) {
  if (typeof v !== "string" || !v) return 0;
  const m = /^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/i.exec(v.trim());
  if (!m || !(m[1] || m[2] || m[3])) return 0;
  const s = (parseInt(m[1] || "0", 10) * 3600) + (parseInt(m[2] || "0", 10) * 60) + parseInt(m[3] || "0", 10);
  return s > 0 && s < 86400 ? s : 0;
}

function parseVideoLink(href: unknown): VideoEmbedReference | null {
  if (typeof href !== "string" || href.length > 2048) return null;
  let u: URL;
  try { u = new URL(href); } catch (e) { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  let id: string | null = null, m: RegExpExecArray | null;
  let out: VideoEmbedReference;
  if (host === "youtu.be") {
    m = /^\/([A-Za-z0-9_-]{11})\/?$/.exec(path);
    id = m ? m[1] as string : null;
  } else if (YOUTUBE_HOST_RE.test(host)) {
    if (path === "/watch" || path === "/watch/") id = u.searchParams.get("v");
    else if ((m = /^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]{11})\/?$/.exec(path))) id = m[1] as string;
  }
  if (id !== null) {
    if (!YOUTUBE_ID_RE.test(id)) return null;
    out = { host: "youtube", id: id };
    const start = parseStart(u.searchParams.get("t") || u.searchParams.get("start") || "");
    if (start) out.start = start;
    return out;
  }
  let hash: string | null = null;
  if (host === "player.vimeo.com") {
    m = /^\/video\/([0-9]{1,12})\/?$/.exec(path);
    if (m) { id = m[1] as string; hash = u.searchParams.get("h"); }
  } else if (VIMEO_HOST_RE.test(host)) {
    if ((m = /^\/(?:video\/)?([0-9]{1,12})(?:\/([0-9a-f]{6,32}))?\/?$/.exec(path))) { id = m[1] as string; hash = m[2] || u.searchParams.get("h"); }
    else if ((m = /^\/(?:channels\/[A-Za-z0-9_-]+|groups\/[A-Za-z0-9_-]+\/videos|album\/[0-9]+\/video|showcase\/[0-9]+\/video)\/([0-9]{1,12})\/?$/.exec(path))) id = m[1] as string;
  }
  if (id === null || !VIMEO_ID_RE.test(id)) return null;
  out = { host: "vimeo", id: id };
  if (hash) {
    if (!VIMEO_HASH_RE.test(hash)) return null;
    out.hash = hash;
  }
  const t = /(?:^|&)t=([0-9hms]+)/i.exec((u.hash || "").replace(/^#/, ""));
  const vs = t ? parseStart(t[1]) : 0;
  if (vs) out.start = vs;
  return out;
}

function parseThumbnailLink(href: unknown): VideoThumbnailReference | null {
  const playable = parseVideoLink(href);
  if (playable) return playable;
  if (typeof href !== "string" || href.length > 2048) return null;
  let u: URL;
  try { u = new URL(href); } catch (e) { return null; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !DROPBOX_HOST_RE.test(u.hostname)) return null;
  const m = /^\/scl\/fi\/([a-z0-9]+)\/[^/]+$/.exec(u.pathname);
  return m && VIDEO_FILE_EXT.test(u.pathname) ? dropboxReference(m[1], u.searchParams.get("rlkey")) : null;
}

function dropboxReference(id: unknown, key: unknown): VideoThumbnailReference | null {
  if (typeof id !== "string" || typeof key !== "string" || !DROPBOX_PART_RE.test(id) || !DROPBOX_PART_RE.test(key)) return null;
  return { host: "dropbox", id: id, key: key };
}

function videoRef(v: VideoThumbnailReference | null | undefined) {
  if (!v) return "";
  if (v.host === "dropbox") return v.id + ":" + v.key;
  return v.host === "vimeo" && v.hash ? v.id + ":" + v.hash : v.id;
}

function parseVideoRef(host: unknown, ref: unknown): VideoThumbnailReference | null {
  if (typeof ref !== "string" || !VIDEO_REF_RE.test(ref)) return null;
  if (host === "youtube") return YOUTUBE_ID_RE.test(ref) ? { host: "youtube", id: ref } : null;
  const parts = ref.split(":");
  if (host === "dropbox") return dropboxReference(parts[0], parts[1]);
  if (host !== "vimeo" || (parts[1] && !VIMEO_HASH_RE.test(parts[1]))) return null;
  if (!VIMEO_ID_RE.test(parts[0] as string)) return null;
  const out: VideoEmbedReference = { host: "vimeo", id: parts[0] as string };
  if (parts[1]) out.hash = parts[1];
  return out;
}

function hostsOr(bases: object | null | undefined) {
  const out: Record<string, string> = {};
  Object.keys(VIDEO_HOSTS).forEach(function (k) {
    out[k] = bases && typeof (bases as Record<string, unknown>)[k] === "string" ? ((bases as Record<string, unknown>)[k] as string).replace(/\/+$/, "") : VIDEO_HOSTS[k as keyof typeof VIDEO_HOSTS];
  });
  return out as Record<keyof typeof VIDEO_HOSTS, string>;
}

function playerUrl(v: unknown, bases?: object | null) {
  if (!v) return null;
  const h = hostsOr(bases);
  if ((v as VideoEmbedFields).host === "youtube" && YOUTUBE_ID_RE.test((v as VideoEmbedFields).id as string)) {
    return h.youtubePlayer + "/embed/" + (v as VideoEmbedFields).id + "?autoplay=1&rel=0&playsinline=1" + ((v as VideoEmbedFields).start ? "&start=" + (v as VideoEmbedFields).start : "");
  }
  if ((v as VideoEmbedFields).host === "vimeo" && VIMEO_ID_RE.test((v as VideoEmbedFields).id as string)) {
    return h.vimeoPlayer + "/video/" + (v as VideoEmbedFields).id + "?autoplay=1&dnt=1" + ((v as VideoEmbedFields).hash && VIMEO_HASH_RE.test((v as VideoEmbedFields).hash as string) ? "&h=" + (v as VideoEmbedFields).hash : "") +
      ((v as VideoEmbedFields).start ? "#t=" + (v as VideoEmbedFields).start + "s" : "");
  }
  return null;
}

function thumbnailRequest(v: VideoThumbnailReference | null | undefined, bases?: object | null) {
  const h = hostsOr(bases);
  if (!v) return null;
  if (v.host === "youtube" && YOUTUBE_ID_RE.test(v.id)) {
    return { kind: "image", url: h.youtubeThumbs + "/vi/" + v.id + "/hqdefault.jpg" };
  }
  if (v.host === "vimeo" && VIMEO_ID_RE.test(v.id)) {
    const page = "https://vimeo.com/" + v.id + (v.hash && VIMEO_HASH_RE.test(v.hash) ? "/" + v.hash : "");
    return { kind: "oembed", url: h.vimeoOembed + "/api/oembed.json?url=" + encodeURIComponent(page) + "&width=640" };
  }
  if (v.host === "dropbox" && dropboxReference(v.id, v.key)) {
    return { kind: "redirect", url: h.dropbox + "/temp_thumb_from_token/c/" + v.id + "?rlkey=" + v.key + "&size=1024x768&size_mode=2" };
  }
  return null;
}

function dropboxThumbnailUrl(location: unknown, bases?: object | null) {
  if (typeof location !== "string" || location.length > 4096) return null;
  let u: URL;
  try { u = new URL(location); } catch (e) { return null; }
  const base = new URL(hostsOr(bases).dropboxThumbs);
  if (u.username || u.password || u.protocol !== base.protocol) return null;
  if (u.host !== base.host && !u.host.endsWith("." + base.host)) return null;
  return u.pathname.indexOf(base.pathname.replace(/\/$/, "") + "/p/thumb/") === 0 ? u.href : null;
}

function oembedThumbnailUrl(json: unknown, bases?: object | null) {
  const h = hostsOr(bases);
  const raw = json && typeof json === "object" ? (json as Record<string, unknown>).thumbnail_url : null;
  if (typeof raw !== "string" || raw.length > 2048) return null;
  let u: URL;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.username || u.password || u.protocol !== new URL(h.vimeoThumbs).protocol) return null;
  if (u.href.indexOf(h.vimeoThumbs + "/video/") !== 0) return null;
  return u.href;
}

function thumbnailRefusal(bytes: unknown) {
  if (!bytes || typeof (bytes as ArrayLike<unknown>).length !== "number") return "NOT_AN_IMAGE";
  if (!(bytes as ArrayLike<unknown>).length) return "EMPTY";
  if ((bytes as ArrayLike<unknown>).length > THUMB_MAX_BYTES) return "TOO_LARGE";
  const mime = blobPolicy.sniffImageMime(bytes);
  if (!mime || THUMB_MIMES.indexOf(mime) === -1 || !blobPolicy.imageDims(bytes)) return "NOT_AN_IMAGE";
  return null;
}

function fail(code: string): Extract<VideoEmbedThumbnail, { ok: false }> { return { ok: false, code: code }; }

function readCapped(res: VideoEmbedResponse, cap: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
  if (declared > cap) {
    try { if (res.body && res.body.cancel) res.body.cancel(); } catch (e) { }
    return Promise.resolve(null);
  }
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    const pump = function (): Promise<Uint8Array | null> {
      return reader.read().then(function (r) {
        if (r.done) {
          const out = new Uint8Array(total);
          let at = 0;
          parts.forEach(function (p) { out.set(p, at); at += p.length; });
          return out;
        }
        const chunk = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value);
        total += chunk.length;
        if (total > cap) { try { reader.cancel(); } catch (e) { } return null; }
        parts.push(chunk);
        return pump();
      });
    };
    return pump();
  }
  return res.arrayBuffer().then(function (buf) {
    return buf.byteLength > cap ? null : new Uint8Array(buf);
  });
}

function request(fetchImpl: VideoEmbedFetch, url: string, timeoutMs: number | undefined, redirect: RequestRedirect = "error"): Promise<VideoEmbedRequestResult> {
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  const timer = setTimeout(function () { timedOut = true; if (ctl) ctl.abort(); }, timeoutMs);
  const init: RequestInit = { method: "GET", redirect: redirect, credentials: "omit", referrerPolicy: "no-referrer" };
  if (ctl) init.signal = ctl.signal;
  let p: Promise<VideoEmbedResponse>;
  try { p = Promise.resolve(fetchImpl(url, init)); } catch (e) { p = Promise.reject(e); }
  return p.then(function (res): VideoEmbedRequestResult {
    clearTimeout(timer);
    if (!res || typeof res.status !== "number") return { code: "NETWORK" };
    if (res.status >= 300 && res.status < 400) return { code: "REDIRECT", location: res.headers.get("location") };
    if (res.status === 404 || res.status === 410) return { code: "NOT_FOUND" };
    if (res.status === 403 || res.status === 401) return { code: "REFUSED" };
    if (res.status < 200 || res.status >= 300) return { code: "HTTP_" + res.status as `HTTP_${string}` };
    return { res: res };
  }, function (): VideoEmbedRequestResult {
    clearTimeout(timer);
    return { code: timedOut ? "TIMEOUT" : "NETWORK" };
  });
}

function fetchVideoThumbnail(v: VideoThumbnailReference | null | undefined, opts?: VideoEmbedOptions | null): Promise<VideoEmbedThumbnail> {
  opts = opts || {};
  const fetchImpl = opts.fetch;
  if (typeof fetchImpl !== "function") return Promise.resolve(fail("NO_FETCH"));
  const first = thumbnailRequest(v, opts.bases);
  if (!first) return Promise.resolve(fail("BAD_REF"));
  const timeoutMs = (opts.timeoutMs as number) > 0 ? opts.timeoutMs : FETCH_TIMEOUT_MS;
  function image(url: string): Promise<VideoEmbedThumbnail> {
    return request(fetchImpl as VideoEmbedFetch, url, timeoutMs).then(function (r) {
      if (r.code) return fail(r.code);
      return readCapped(r.res, THUMB_MAX_BYTES).then(function (bytes): VideoEmbedThumbnail {
        if (!bytes) return fail("TOO_LARGE");
        const why = thumbnailRefusal(bytes);
        if (why) return fail(why);
        return { ok: true, bytes: bytes, mime: blobPolicy.sniffImageMime(bytes) as NonNullable<ReturnType<typeof blobPolicy.sniffImageMime>> };
      });
    }).then(null, function () { return fail("NETWORK"); });
  }
  if (first.kind === "image") return image(first.url);
  if (first.kind === "redirect") {
    return request(fetchImpl, first.url, timeoutMs, "manual").then(function (r) {
      const url = r.code === "REDIRECT" ? dropboxThumbnailUrl(r.location, opts.bases) : null;
      return url ? image(url) : fail(r.code && r.code !== "REDIRECT" ? r.code : "BAD_REDIRECT");
    });
  }
  return request(fetchImpl, first.url, timeoutMs).then(function (r) {
    if (r.code) return fail(r.code);
    return readCapped(r.res, OEMBED_MAX_BYTES).then(function (bytes) {
      if (!bytes) return fail("BAD_OEMBED");
      let json: unknown;
      try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch (e) { return fail("BAD_OEMBED"); }
      const url = oembedThumbnailUrl(json, opts.bases);
      return url ? image(url) : fail("BAD_OEMBED");
    });
  }).then(null, function () { return fail("NETWORK"); });
}

function embeddableVideo(link: unknown) {
  return link && (link as Record<string, unknown>).href ? parseVideoLink((link as Record<string, unknown>).href) : null;
}

interface VideoPathFileSystem {
  readonly realpath: (path: string) => Promise<string>;
  readonly stat: (path: string) => Promise<{ isFile: () => boolean }>;
}

type VideoPathVerdict = { ok: true; path: string } | { ok: false; code: "REFUSED" | "GONE" };

function missingFile(e: unknown): boolean {
  const code = e && typeof e === "object" ? (e as { code?: unknown }).code : null;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function openableVideoPath(p: unknown, style: VideoPathStyle, fs: VideoPathFileSystem, allow: RegExp = VIDEO_FILE_EXT): Promise<VideoPathVerdict> {
  if (videoPathProblem(p, style, allow) !== null) return { ok: false, code: "REFUSED" };
  let real: string;
  try { real = await fs.realpath(p as string); } catch (e) { return { ok: false, code: missingFile(e) ? "GONE" : "REFUSED" }; }
  if (typeof real !== "string" || hasControlCharacter(real) || !allow.test(real)) return { ok: false, code: "REFUSED" };
  let isFile: boolean;
  try { isFile = (await fs.stat(real)).isFile(); } catch (e) { return { ok: false, code: missingFile(e) ? "GONE" : "REFUSED" }; }
  return isFile ? { ok: true, path: real } : { ok: false, code: "REFUSED" };
}

interface BundlePaths {
  readonly join: (...parts: string[]) => string;
  readonly dirname: (p: string) => string;
  readonly basename: (p: string) => string;
}

interface BundleFileSystem extends VideoPathFileSystem {
  readonly lstat: (p: string) => Promise<{ isDirectory: () => boolean; isSymbolicLink: () => boolean }>;
}

function bundleableName(name: unknown, allow: RegExp): name is string {
  return bundledNameProblem(name) === null && allow.test(name as string);
}

function bundleFolderOf(scriptPath: string, paths: BundlePaths): string {
  return paths.join(paths.dirname(scriptPath), bundleFolderName(paths.basename(scriptPath)));
}

function numberedName(name: string, n: number): string {
  if (n <= 1) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) + " (" + n + ")" + name.slice(dot) : name + " (" + n + ")";
}

function samePath(a: string, b: string, foldCase: boolean): boolean {
  return foldCase ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function realBundleFolder(scriptPath: string, fs: BundleFileSystem, paths: BundlePaths): Promise<VideoPathVerdict> {
  const folder = bundleFolderOf(scriptPath, paths);
  try {
    const st = await fs.lstat(folder);
    if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, code: "REFUSED" };
    return { ok: true, path: await fs.realpath(folder) };
  } catch (e) { return { ok: false, code: missingFile(e) ? "GONE" : "REFUSED" }; }
}

async function resolveBundledFile(scriptPath: string, name: unknown, allow: RegExp, fs: BundleFileSystem, paths: BundlePaths, foldCase: boolean): Promise<VideoPathVerdict> {
  if (!bundleableName(name, allow)) return { ok: false, code: "REFUSED" };
  const folder = await realBundleFolder(scriptPath, fs, paths);
  if (!folder.ok) return folder;
  let real: string;
  try { real = await fs.realpath(paths.join(folder.path, name)); } catch (e) { return { ok: false, code: missingFile(e) ? "GONE" : "REFUSED" }; }
  if (typeof real !== "string" || hasControlCharacter(real) || !allow.test(real)) return { ok: false, code: "REFUSED" };
  if (!samePath(paths.dirname(real), folder.path, foldCase)) return { ok: false, code: "REFUSED" };
  let isFile: boolean;
  try { isFile = (await fs.stat(real)).isFile(); } catch (e) { return { ok: false, code: missingFile(e) ? "GONE" : "REFUSED" }; }
  return isFile ? { ok: true, path: real } : { ok: false, code: "REFUSED" };
}

function findMarkdownDataBlock(text: unknown): { readonly json: string; readonly before: string } | null {
  const lines = String(text || "").replace(/\r\n|\r/g, "\n").split("\n");
  let openAt = -1, fenceLen = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(~{3,})\s*splitpage\s*$/.exec(lines[i] ?? "");
    if (m) { openAt = i; fenceLen = (m[1] ?? "").length; }
  }
  if (openAt === -1) return null;
  const closeRe = new RegExp("^~{" + fenceLen + ",}\\s*$");
  let closeAt = -1;
  for (let i = openAt + 1; i < lines.length; i++) {
    if (closeRe.test(lines[i] ?? "")) { closeAt = i; break; }
  }
  return {
    json: lines.slice(openAt + 1, closeAt === -1 ? lines.length : closeAt).join("\n"),
    before: lines.slice(0, openAt).join("\n")
  };
}

function projectRecord(text: string): unknown {
  try { return JSON.parse(text); } catch { }
  const block = findMarkdownDataBlock(text);
  if (!block) return null;
  try { return JSON.parse(block.json); } catch { return null; }
}

type FileLocation = { kind: "bundled"; name: string } | { kind: "path"; path: string };
interface FileLinkHolder { location: FileLocation }

function fileLinksIn(record: unknown): FileLinkHolder[] {
  const found: FileLinkHolder[] = [];
  const pending: unknown[] = [record];
  for (let i = 0; i < pending.length; i++) {
    const value = pending[i];
    if (!value || typeof value !== "object") continue;
    const at = (value as { location?: unknown }).location as { kind?: unknown; name?: unknown; path?: unknown } | null | undefined;
    if (at && typeof at === "object" && ((at.kind === "bundled" && typeof at.name === "string") || (at.kind === "path" && typeof at.path === "string"))) {
      found.push(value as FileLinkHolder);
    }
    for (const child of Object.values(value)) if (child && typeof child === "object") pending.push(child);
  }
  return found;
}

function bundledNamesInProject(text: string): string[] {
  const names = new Set<string>();
  for (const holder of fileLinksIn(projectRecord(text))) if (holder.location.kind === "bundled") names.add(holder.location.name);
  return [...names].sort();
}

export type { BundleFileSystem, BundlePaths, FileLinkHolder, FileLocation, VideoPathFileSystem, VideoPathVerdict };

export {
  ATTACHABLE_FILE,
  bundleFolderOf,
  bundledNamesInProject,
  bundleableName,
  fileLinksIn,
  findMarkdownDataBlock,
  missingFile,
  numberedName,
  projectRecord,
  realBundleFolder,
  resolveBundledFile,
  samePath,
  FETCH_TIMEOUT_MS,
  PLAYER_ORIGINS,
  THUMB_MAX_BYTES,
  THUMB_MIMES,
  VIDEO_HOSTS,
  VIDEO_REF_RE,
  embeddableVideo,
  fetchVideoThumbnail,
  oembedThumbnailUrl,
  openableVideoPath,
  parseStart,
  parseThumbnailLink,
  parseVideoLink,
  parseVideoRef,
  playerUrl,
  thumbnailRefusal,
  thumbnailRequest,
  videoRef
};
