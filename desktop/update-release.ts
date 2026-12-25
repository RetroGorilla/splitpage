"use strict";

import type * as NodePath from "node:path";
import type { createQuitFiles } from "./quit-files.ts";

const path: typeof NodePath = require("node:path");

type QuitHandover = ReturnType<typeof createQuitFiles>["handover"];
type DesktopReleaseAsset = { name: string; browser_download_url: string; size?: unknown; digest?: unknown };

const SAFE_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

const INSTALLER_EXT: Record<string, string> = { win32: ".exe", darwin: ".dmg", linux: ".appimage" };

const DEFAULT_UPDATE_API =
  "https://api.github.com/repos/RetroGorilla/splitpage/releases/latest";

const CHECKSUMS_ASSET = /^SHA256SUMS(\.txt)?$/i;

const CHECKSUMS_MAX_CHARS = 200000;

const RELEASE_SEGMENT = "[A-Za-z0-9][A-Za-z0-9._+-]*";

const RELEASE_PATHS = {
  download: new RegExp(`^/RetroGorilla/splitpage/releases/download/${RELEASE_SEGMENT}/${RELEASE_SEGMENT}$`),
  tag: new RegExp(`^/RetroGorilla/splitpage/releases/tag/${RELEASE_SEGMENT}$`)
};

const RELEASE_ASSET_HOST = "https://release-assets.githubusercontent.com";

// why: GitHub redirects this repository's release downloads to its asset host under the repository's numeric id
const RELEASE_ASSET_HOST_PATH = /^\/github-production-release-asset\/1349872068\/[A-Za-z0-9-]+$/;

function hasReleaseAssets(assets: unknown, apiUrl: string = DEFAULT_UPDATE_API, testMode = false, tagName?: string) {
  return Array.isArray(assets) && assets.length > 0 && assets.every((a) => isReleaseAsset(a, apiUrl, testMode, tagName));
}

function splitVersion(v: unknown) {
  const s = String(v).trim().replace(/\+.*$/, "");
  const dash = s.indexOf("-");
  return {
    core: (dash === -1 ? s : s.slice(0, dash)).split(".").map((n) => parseInt(n, 10) || 0),
    pre: dash === -1 ? [] : s.slice(dash + 1).split(".").filter(Boolean)
  };
}

function compareVersions(a: unknown, b: unknown) {
  const va = splitVersion(a), vb = splitVersion(b);
  for (let i = 0; i < Math.max(va.core.length, vb.core.length); i++) {
    const na = va.core[i] || 0, nb = vb.core[i] || 0;
    if (na !== nb) return na < nb ? -1 : 1;
  }
  if (!va.pre.length || !vb.pre.length) return va.pre.length === vb.pre.length ? 0 : (va.pre.length ? -1 : 1);
  for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
    const x = va.pre[i], y = vb.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (+x !== +y) return +x < +y ? -1 : 1; continue; }
    if (nx !== ny) return nx ? -1 : 1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function parseCanonicalUrl(urlString: unknown, allowQuery: boolean) {
  if (typeof urlString !== "string") return null;
  let parsed;
  try { parsed = new URL(urlString); } catch { return null; }
  if (parsed.href !== urlString || parsed.username || parsed.password || urlString.includes("#")) return null;
  if (!allowQuery && urlString.includes("?")) return null;
  return parsed;
}

function isAllowedReleasePath(urlString: unknown, apiUrl: unknown, testMode: boolean, kind: "download" | "tag") {
  const parsed = parseCanonicalUrl(urlString, false);
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return false;
  if (testMode && typeof apiUrl === "string" && apiUrl !== DEFAULT_UPDATE_API) {
    try { if (parsed.origin === new URL(apiUrl).origin) return true; } catch { }
  }
  return parsed.origin === "https://github.com" && RELEASE_PATHS[kind].test(parsed.pathname);
}

function isAllowedDownloadHost(urlString: unknown, apiUrl: unknown, testMode = false) {
  return isAllowedReleasePath(urlString, apiUrl, testMode, "download");
}

function isAllowedDownloadHop(urlString: unknown, apiUrl: unknown, testMode = false) {
  if (isAllowedDownloadHost(urlString, apiUrl, testMode)) return true;
  const parsed = parseCanonicalUrl(urlString, true);
  return !!parsed && parsed.origin === RELEASE_ASSET_HOST && RELEASE_ASSET_HOST_PATH.test(parsed.pathname);
}

function isAllowedReleaseUrl(urlString: unknown, apiUrl: unknown, testMode = false) {
  return isAllowedReleasePath(urlString, apiUrl, testMode, "tag");
}

function isReleaseAsset(asset: unknown, apiUrl: string, testMode: boolean, tagName?: string): asset is DesktopReleaseAsset {
  if (!asset || typeof asset !== "object" || Array.isArray(asset)) return false;
  const entry = asset as Record<string, unknown>;
  if (typeof entry.name !== "string" || !SAFE_ASSET_NAME.test(entry.name)
    || !isAllowedDownloadHost(entry.browser_download_url, apiUrl, testMode)) return false;
  const url = new URL(entry.browser_download_url as string);
  if (testMode && apiUrl !== DEFAULT_UPDATE_API && url.origin === new URL(apiUrl).origin) return true;
  const parts = url.pathname.split("/");
  return parts.at(-1) === entry.name && (tagName === undefined || parts.at(-2) === tagName);
}

function describeAsset(asset: DesktopReleaseAsset) {
  return {
    name: path.basename(asset.name),
    url: asset.browser_download_url,
    size: Number.isSafeInteger(asset.size) && (asset.size as number) >= 0 ? asset.size as number : 0,
    digest: typeof asset.digest === "string" && /^sha256:[0-9a-f]{64}$/i.test(asset.digest)
      ? asset.digest.slice(7).toLowerCase() : null
  };
}

function pickUpdateAsset(assets: readonly unknown[] | null | undefined, { platform, arch, apiUrl, testMode = false }: { platform: string; arch: string; apiUrl: string; testMode?: boolean }) {
  const ext = INSTALLER_EXT[platform];
  if (!ext) return null;
  const candidates = (assets || []).filter((a): a is DesktopReleaseAsset => isReleaseAsset(a, apiUrl, testMode)
    && a.name.toLowerCase().endsWith(ext));
  if (!candidates.length) return null;

  const other = ["x64", "arm64", "ia32", "armv7l"].filter((a) => a !== arch);
  const mentions = (name: unknown, token: string) => new RegExp(`(^|[^a-z0-9])${token}([^a-z0-9]|$)`, "i").test(name as string);

  const mine = candidates.filter((a) => mentions((a as DesktopReleaseAsset).name, arch));
  if (mine.length === 1) return describeAsset(mine[0] as DesktopReleaseAsset);
  if (mine.length > 1) return null;

  const neutral = candidates.filter((a) => !other.some((o) => mentions((a as DesktopReleaseAsset).name, o)));
  if (neutral.length === 1) return describeAsset(neutral[0] as DesktopReleaseAsset);
  return null;
}

function findChecksumsAsset(assets: readonly unknown[] | null | undefined, apiUrl: string, testMode = false): unknown {
  return (assets || []).find((a) => isReleaseAsset(a, apiUrl, testMode) && CHECKSUMS_ASSET.test(a.name)) || null;
}

function checksumFor(text: string, assetName: string) {
  if (text.length > CHECKSUMS_MAX_CHARS) return null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line);
    if (m && path.basename(m[2] as string) === assetName) return (m[1] as string).toLowerCase();
  }
  return null;
}

type DetachedChild = { pid?: number | undefined; on: (event: "error", listener: () => void) => unknown; unref: () => void };
type DetachedSpawn = (command: string, args: readonly string[], options: { detached: boolean; stdio: "ignore"; windowsHide: boolean }) => DetachedChild;

function startDetached(spawn: DetachedSpawn, file: string) {
  const child = spawn(file, [], { detached: true, stdio: "ignore", windowsHide: false });
  // why: a start that fails can report it only as a later "error" event, which unheard is a main-process crash
  child.on("error", () => {});
  if (child.pid === undefined) throw new Error("The installer could not be started.");
  child.unref();
}

type OpenWhileQuitting = {
  app: { quit: () => void; releaseSingleInstanceLock: () => void };
  shell: { openPath: (file: string) => Promise<string> };
  dialog: { showErrorBox: (title: string, content: string) => void };
  handover?: Pick<QuitHandover, "started">;
};

function openWhileQuitting(event: { preventDefault: () => void }, { app, shell, dialog, handover }: OpenWhileQuitting, installer: string) {
  event.preventDefault();
  // why: a new copy opened while this app holds the single-instance lock would find it taken and quit
  app.releaseSingleInstanceLock();
  // why: openPath tells a failure only in its answer, and an answer that never comes must not keep the app open
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outOfTime = new Promise<string>((resolve) => { timer = setTimeout(() => resolve(""), 5000); });
  void Promise.race([shell.openPath(installer), outOfTime]).catch((error: unknown) => String(error)).then((failure) => {
    clearTimeout(timer);
    // why: the answer can come while Electron is still inside will-quit, where it ignores a quit
    setImmediate(() => {
      if (failure) dialog.showErrorBox("Could not open the update", failure + "\n\nThe downloaded installer is at:\n" + installer);
      else handover?.started();
      app.quit();
    });
  });
}

const REPORT_WAIT_MS = 60000;

type InstallerChild = {
  pid?: number | undefined;
  on: {
    (event: "error", listener: (error: Error) => void): unknown;
    (event: "spawn", listener: () => void): unknown;
  };
  unref: () => void;
};
type InstallerStart = {
  app: OpenWhileQuitting["app"];
  shell: OpenWhileQuitting["shell"];
  dialog: OpenWhileQuitting["dialog"] & {
    showMessageBox: (options: { type: "error"; buttons: string[]; title: string; message: string; detail: string; signal: AbortSignal }) => Promise<unknown>;
  };
  handover: QuitHandover;
  spawn: (file: string, args: readonly string[], options: { detached: boolean; stdio: "ignore"; windowsHide?: boolean }) => InstallerChild;
  chmod: (file: string, mode: number) => void;
};

// why: the single-instance lock stays held here, since a second copy that opens the profile now can erase what is in it
function reportThenQuit({ app, dialog, handover }: InstallerStart, failure: string, installer: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // why: every window is gone by now, so a box nobody answers must not keep the app running
  const outOfTime = new Promise<void>((resolve) => { timer = setTimeout(resolve, REPORT_WAIT_MS); });
  const box = new AbortController();
  const startedAgain = new Promise<void>((resolve) => { handover.onSecondStart(() => { box.abort(); resolve(); }); });
  const answered = dialog.showMessageBox({
    type: "error", buttons: ["OK"], title: "Splitpage", message: "Could not start the update",
    detail: failure + "\n\nThe downloaded installer is at:\n" + installer, signal: box.signal
  });
  void Promise.race([answered, outOfTime, startedAgain]).catch(() => {}).then(() => {
    clearTimeout(timer);
    setImmediate(() => app.quit());
  });
}

function startAppImage({ spawn, chmod }: InstallerStart, installer: string, files: readonly string[]) {
  return new Promise<string>((resolve) => {
    chmod(installer, 0o755);
    const child = spawn(installer, files, { detached: true, stdio: "ignore" });
    child.on("spawn", () => resolve(""));
    child.on("error", (error) => resolve(error.message));
    child.unref();
  }).catch((error: unknown) => (error as Error).message);
}

function installWhileQuitting(event: { preventDefault: () => void }, deps: InstallerStart, installer: string, platform: string):
  { ok: true } | { ok: false; error: "could-not-run"; message: string } {
  if (platform === "win32") {
    try {
      startDetached(deps.spawn, installer);
    } catch (error) {
      const { message } = error as Error;
      event.preventDefault();
      reportThenQuit(deps, message, installer);
      return { ok: false, error: "could-not-run", message };
    }
  } else if (platform === "linux") {
    event.preventDefault();
    const files = deps.handover.files();
    void startAppImage(deps, installer, files).then((failure) => {
      if (failure) return reportThenQuit(deps, failure, installer);
      deps.handover.started(files.length);
      // why: the new copy quits if it finds the lock taken, and the quit may be ignored until will-quit has returned
      setImmediate(() => { deps.app.releaseSingleInstanceLock(); deps.app.quit(); });
    });
  } else {
    openWhileQuitting(event, deps, installer);
  }
  return { ok: true };
}

export type { installWhileQuitting, openWhileQuitting, startDetached, DEFAULT_UPDATE_API, hasReleaseAssets, compareVersions, isAllowedDownloadHost, isAllowedDownloadHop, isAllowedReleaseUrl, pickUpdateAsset, findChecksumsAsset, checksumFor };

module.exports = {
  DEFAULT_UPDATE_API,
  hasReleaseAssets,
  compareVersions,
  isAllowedDownloadHost,
  isAllowedDownloadHop,
  isAllowedReleaseUrl,
  pickUpdateAsset,
  findChecksumsAsset,
  checksumFor,
  startDetached,
  openWhileQuitting,
  installWhileQuitting
};
