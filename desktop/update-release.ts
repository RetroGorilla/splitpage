"use strict";

import type * as NodePath from "node:path";
import type * as NodeFsPromises from "node:fs/promises";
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

type InstallerPipe = { on: (event: "data", listener: (chunk: unknown) => void) => unknown; destroy: () => void };
type InstallerChild = {
  pid?: number | undefined;
  stdout?: InstallerPipe | null;
  stderr?: InstallerPipe | null;
  kill: (signal: "SIGKILL") => unknown;
  on: {
    (event: "error", listener: (error: Error) => void): unknown;
    (event: "spawn", listener: () => void): unknown;
    (event: "close", listener: (code: number | null) => void): unknown;
  };
  unref: () => void;
};
type AppImageFiles = Pick<typeof NodeFsPromises, "realpath" | "stat" | "readdir" | "rename" | "rm">;
type RunningProgram = { env: Readonly<Record<string, string | undefined>>; execPath: string };
type InstallerStart = {
  app: OpenWhileQuitting["app"] & { isPackaged: boolean };
  shell: OpenWhileQuitting["shell"];
  dialog: OpenWhileQuitting["dialog"] & {
    showMessageBox: (options: { type: "error"; buttons: string[]; title: string; message: string; detail: string; signal: AbortSignal }) => Promise<unknown>;
  };
  handover: QuitHandover;
  spawn: (file: string, args: readonly string[], options: { detached: boolean; stdio: "ignore" | ["ignore", "pipe", "pipe"]; windowsHide?: boolean }) => InstallerChild;
  files: AppImageFiles;
  running: RunningProgram;
};

// why: the single-instance lock stays held here, since a second copy that opens the profile now can erase what is in it
function reportThenQuit({ app, dialog, handover }: InstallerStart, message: string, detail: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // why: every window is gone by now, so a box nobody answers must not keep the app running
  const outOfTime = new Promise<void>((resolve) => { timer = setTimeout(resolve, REPORT_WAIT_MS); });
  const box = new AbortController();
  const startedAgain = new Promise<void>((resolve) => { handover.onSecondStart(() => { box.abort(); resolve(); }); });
  const answered = dialog.showMessageBox({ type: "error", buttons: ["OK"], title: "Splitpage", message, detail, signal: box.signal });
  void Promise.race([answered, outOfTime, startedAgain]).catch(() => {}).then(() => {
    clearTimeout(timer);
    setImmediate(() => app.quit());
  });
}

// why: another AppImage's variables are inherited by what it starts, so this program must be inside the mount they name
async function runningAppImage(packaged: boolean, { env, execPath }: RunningProgram, files: AppImageFiles) {
  const image = env.APPIMAGE, mount = env.APPDIR;
  const unusable = "Splitpage was not started from an AppImage that it can replace.";
  if (!packaged || !image || !mount || !path.isAbsolute(image) || !path.isAbsolute(mount)) throw new Error(unusable);
  const target = await files.realpath(image);
  const inside = path.relative(await files.realpath(mount), await files.realpath(execPath));
  if (inside.split(path.sep)[0] === ".." || path.isAbsolute(inside)) throw new Error(unusable);
  const stat = await files.stat(target, { bigint: true });
  if (!stat.isFile()) throw new Error(unusable);
  return { target, stat };
}

type AppImage = Awaited<ReturnType<typeof runningAppImage>>;
export type VerifiedInstaller = { path: string; digest: string; image: AppImage | null };

class UnsafeReplacement extends Error {}

function checkDestination(original: AppImage | null, current: AppImage) {
  if (!original || original.target !== current.target || original.stat.dev !== current.stat.dev
    || original.stat.ino !== current.stat.ino || original.stat.size !== current.stat.size
    || original.stat.mtimeNs !== current.stat.mtimeNs || original.stat.ctimeNs !== current.stat.ctimeNs) {
    throw new UnsafeReplacement("The AppImage has changed. Open the installed copy to check for updates again.");
  }
}

// why: an older version started the AppImage in the download folder, and clearing that must not remove it
async function clearUpdates(dir: string, running: string | null, files: AppImageFiles): Promise<string | null> {
  if (!running || path.dirname(running) !== await files.realpath(dir).catch(() => "")) {
    await files.rm(dir, { recursive: true, force: true });
    return null;
  }
  const kept = path.basename(running);
  for (const name of await files.readdir(dir)) {
    if (name !== kept) await files.rm(path.join(dir, name), { recursive: true, force: true });
  }
  return kept;
}

async function prepareUpdateTarget(dir: string, asset: string, running: AppImage | null, files: AppImageFiles & Pick<typeof NodeFsPromises, "mkdir">) {
  const kept = await clearUpdates(dir, running?.target ?? null, files);
  const target = path.join(dir, kept === asset ? "new-" + asset : asset);
  if (path.dirname(path.resolve(target)) !== path.resolve(dir)) throw new Error("bad asset name");
  await files.mkdir(dir, { recursive: true });
  return target;
}

const REPLACE_WAIT_MS = 120000;
const TOOL_END_WAIT_MS = 2000;
const tooSlow = () => new Error("Copying it took too long.");

// why: Electron's exit waits for a file call still stuck in Node's thread pool, so slow work runs in a program to kill
function runTool({ spawn }: InstallerStart, file: string, args: readonly string[], limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (limit <= 0) return reject(tooSlow());
    const child = spawn(file, args, { detached: false, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let said = "";
    let late = false;
    let unkillable: ReturnType<typeof setTimeout> | undefined;
    const done = (error?: Error) => {
      clearTimeout(timer);
      clearTimeout(unkillable);
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      if (error) reject(error); else resolve(output);
    };
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
      // why: a program stuck on a dead drive may not end even when killed, and that must not hold the quit either
      unkillable = setTimeout(() => done(tooSlow()), TOOL_END_WAIT_MS);
    }, limit);
    child.stdout?.on("data", (chunk) => { output = (output + String(chunk)).slice(0, 64); });
    child.stderr?.on("data", (chunk) => { said = (said + String(chunk)).slice(-500); });
    child.on("error", done);
    child.on("close", (code) => done(late ? tooSlow() : code === 0 ? undefined : new Error(said.trim() || file + " failed")));
  });
}

// why: the running AppImage is mounted and is the user's working copy, so only a rename of a finished file touches it
async function replaceAppImage(update: VerifiedInstaller, deps: InstallerStart): Promise<string> {
  const { app, running, files } = deps;
  const deadline = Date.now() + REPLACE_WAIT_MS;
  const tool = (file: string, args: readonly string[]) => runTool(deps, file, args, deadline - Date.now());
  // why: the checks below run in this process, so a drive that has stopped answering is met by a program first
  if (running.env.APPIMAGE) await tool("/bin/sh", ["-c", 'test -e "$0" || :', running.env.APPIMAGE]);
  const current = await runningAppImage(app.isPackaged, running, files);
  checkDestination(update.image, current);
  const { target } = current;
  const mode = Number(current.stat.mode);
  const ours = path.join(path.dirname(target), "." + path.basename(target) + ".update-");
  const temporary = ours + process.pid;
  try {
    // why: a logout during an earlier copy leaves a file as large as the update, under that process's number
    await tool("/bin/sh", ["-c", 'exec /bin/rm -f -- "$0"*', ours]).catch(() => {});
    // why: excl refuses a link or folder waiting at that name, so nothing is written through it
    await tool("/bin/dd", ["if=" + update.path, "of=" + temporary, "bs=4M", "conv=excl,fsync", "status=none"]);
    const digest = await tool("/bin/sha256sum", ["--zero", "--", temporary]).catch((error: Error) => {
      throw new UnsafeReplacement("Could not verify the update. " + error.message);
    });
    if (digest !== update.digest) throw new UnsafeReplacement("The update does not match the release. Download it again.");
    await tool("/bin/chmod", [((mode & 0o777) | 0o100).toString(8), temporary]);
    checkDestination(update.image, await runningAppImage(app.isPackaged, running, files));
    if (Date.now() >= deadline) throw tooSlow();
    // why: not timed, since quitting while a rename is still stuck would leave this process without its lock
    await files.rename(temporary, target);
  } catch (error) {
    await runTool(deps, "/bin/rm", ["-f", "--", temporary], TOOL_END_WAIT_MS).catch(() => {});
    throw error;
  }
  return target;
}

function startAppImage({ spawn }: InstallerStart, image: string, args: readonly string[]) {
  return new Promise<string>((resolve) => {
    const child = spawn(image, args, { detached: true, stdio: "ignore" });
    child.on("spawn", () => resolve(""));
    child.on("error", (error) => resolve(error.message));
    child.unref();
  }).catch((error: unknown) => (error as Error).message);
}

function installWhileQuitting(event: { preventDefault: () => void }, deps: InstallerStart, update: VerifiedInstaller, platform: string):
  { ok: true } | { ok: false; error: "could-not-run"; message: string } {
  const installer = update.path;
  if (platform === "win32") {
    try {
      startDetached(deps.spawn, installer);
    } catch (error) {
      const { message } = error as Error;
      event.preventDefault();
      reportThenQuit(deps, "Could not start the update", message + "\n\nThe downloaded installer is at:\n" + installer);
      return { ok: false, error: "could-not-run", message };
    }
  } else if (platform === "linux") {
    event.preventDefault();
    void replaceAppImage(update, deps).then(async (image) => {
      const passed = deps.handover.files();
      const failure = await startAppImage(deps, image, passed);
      if (failure) return reportThenQuit(deps, "Could not start the update", failure + "\n\nThe update is installed at:\n" + image);
      deps.handover.started(passed.length);
      // why: the new copy quits if it finds the lock taken, and the quit may be ignored until will-quit has returned
      setImmediate(() => { deps.app.releaseSingleInstanceLock(); deps.app.quit(); });
    }, async (error: unknown) => {
      if (error instanceof UnsafeReplacement) return reportThenQuit(deps, "Could not install the update", error.message);
      // why: the user may move the download themselves, and an AppImage has to be executable to be started
      await runTool(deps, "/bin/chmod", ["755", installer], TOOL_END_WAIT_MS).catch(() => {});
      reportThenQuit(deps, "Could not install the update", "The new version could not be put in place: "
        + (error as Error).message + "\n\nYou can move it yourself. The downloaded file is at:\n" + installer);
    });
  } else {
    openWhileQuitting(event, deps, installer);
  }
  return { ok: true };
}

export type { runningAppImage, prepareUpdateTarget, installWhileQuitting, openWhileQuitting, startDetached, DEFAULT_UPDATE_API, hasReleaseAssets, compareVersions, isAllowedDownloadHost, isAllowedDownloadHop, isAllowedReleaseUrl, pickUpdateAsset, findChecksumsAsset, checksumFor };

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
  installWhileQuitting,
  runningAppImage,
  prepareUpdateTarget
};
