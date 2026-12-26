import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import vm from "node:vm";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { compileFixtures } from "../../tools/ts-fixtures.mjs";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const {
  DEFAULT_UPDATE_API, hasReleaseAssets, compareVersions, isAllowedDownloadHost, isAllowedDownloadHop, isAllowedReleaseUrl, pickUpdateAsset,
  findChecksumsAsset, checksumFor,
  startDetached
} = require(path.join(here, "..", "update-release.ts"));

const cases = [];
const notThere = path.join(os.tmpdir(), "splitpage-no-such-installer-" + process.pid + ".exe");
const test = (name, fn) => cases.push({ name, fn });

const API = DEFAULT_UPDATE_API;
const LOCAL_API = "http://127.0.0.1:4567/releases/latest";
const gh = (name) => "https://github.com/RetroGorilla/splitpage/releases/download/v9.9.9/" + name;
const asset = (name, url, size) => ({ name, browser_download_url: url === undefined ? gh(name) : url, size });
const HASH = "ab".repeat(32);
const ASSET_HOST = "https://release-assets.githubusercontent.com/github-production-release-asset/1349872068/";
const signed = (id) => ASSET_HOST + id
  + "?sp=r&sv=2018-11-09&sr=b&spr=https&se=2026-11-06T19%3A23%3A10Z&rscd=attachment%3B+filename%3DSHA256SUMS.txt&sig=a%2Fb%3D";

const waiters = new Set();
// why: wake waiters only after the step that changed something has run on to its next await
const changed = () => setImmediate(() => { for (const wake of [...waiters]) wake(); });

const PAYLOAD = Buffer.from("test installer");
const DIGEST = crypto.createHash("sha256").update(PAYLOAD).digest("hex");

function updateFlow(body, platform = "win32", redirects = {}, options = {}) {
  const installerName = options.installerName ?? "setup-x64.exe";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-update-test-"));
  const main = fs.readFileSync(path.join(here, "..", "main.ts"), "utf8");
  const source = stripTypeScriptTypes(main.slice(main.indexOf("function readAppVersion()"), main.indexOf("const videoEmbed: typeof VideoEmbed")));
  const requests = [], launches = [], served = [];
  let noInstaller = 0;
  const handover = { onSecondStart() {}, files: () => [], started() {}, noInstaller() { noInstaller++; } };
  const writes = [];
  let reads = 0, cancelled = false, locked = false, writeCalls = 0, installers = 0;
  const clock = { now: 0, next: 1, timers: new Map() };
  const advance = (ms) => {
    clock.now += ms;
    for (const [id, timer] of [...clock.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > clock.now || !clock.timers.has(id)) continue;
      clock.timers.delete(id);
      timer.fn();
    }
  };
  const untilAborted = (signal) => new Promise((_, reject) => {
    const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
  });
  const cancel = async () => {
    cancelled = true;
    if (options.cancelError) throw new Error("injected cancel failure");
  };
  const installerResponse = (init) => {
    const chunks = options.chunks || [PAYLOAD];
    const attempt = ++installers;
    let index = 0;
    return {
      ok: true,
      headers: new Headers(options.contentLength === undefined ? {} : { "content-length": options.contentLength }),
      body: {
        getReader: () => {
          assert.equal(locked, false);
          locked = true;
          return {
            read: async () => {
              assert.equal(locked, true);
              if (options.readError) throw new Error("injected read failure");
              const gate = options.pace?.(attempt, index);
              changed();
              if (gate) await Promise.race([gate, untilAborted(init?.signal)]);
              if (index >= chunks.length) return { done: true };
              reads++;
              return { done: false, value: chunks[index++] };
            },
            cancel,
            releaseLock: () => { locked = false; }
          };
        },
        cancel: async () => { assert.equal(locked, false); await cancel(); }
      }
    };
  };
  let finishQuit, guard = null;
  const follow = async (start, check, init) => {
    requests.push(start);
    changed();
    for (let url = start, hops = 0; hops < 5; hops++) {
      let cancel = false;
      if (check) check({ url }, (r) => { cancel = !!r.cancel; });
      if (cancel) throw new Error("net::ERR_BLOCKED_BY_CLIENT");
      served.push(url);
      if (redirects[url]) { url = redirects[url]; continue; }
      if (url === API && options.stallCheck) return untilAborted(init?.signal);
      if (url === API) return Response.json(body);
      if (url.endsWith(installerName) || url.startsWith(ASSET_HOST + "installer")) return installerResponse(init);
      if (url.endsWith("SHA256SUMS.txt") || url.startsWith(ASSET_HOST + "sums")) return new Response((options.checksum ?? DIGEST) + "  " + installerName + "\n");
      throw new Error("unexpected fetch " + JSON.stringify(url));
    }
    throw new Error("too many redirects");
  };
  const context = {
    ...require(path.join(here, "..", "update-release.ts")),
    fs, fsp: { ...fs.promises, open: async (...args) => {
      if (options.openError) throw new Error("injected open failure");
      const handle = await fs.promises.open(...args);
      return { close: () => handle.close(), write: async (buf) => {
        if (++writeCalls === options.writeErrorOnCall) throw new Error("injected write failure");
        const part = buf.subarray(0, options.writeLimit ?? buf.length);
        const result = await handle.write(part);
        writes.push(Buffer.from(part.subarray(0, result.bytesWritten)));
        changed();
        return result;
      } };
    } }, path, crypto, Buffer, URL, Date, AbortController,
    setTimeout: (fn, ms) => { const id = clock.next++; clock.timers.set(id, { fn, at: clock.now + (ms ?? 0) }); return id; },
    clearTimeout: (id) => { clock.timers.delete(id); },
    APP_ROOT: dir, TEST_MODE: false, SKIP_UPDATE_CHECK: false,
    process: { platform, arch: "x64", env: { SPLITPAGE_UPDATE_API: LOCAL_API } },
    app: { getVersion: () => "0", getPath: () => dir, quit() {}, releaseSingleInstanceLock() {} }, tabs: new Map(),
    dialog: { showErrorBox() {}, showMessageBox: async () => ({ response: 0 }) },
    net: { fetch: (url, init) => follow(url, null, init) },
    session: { fromPartition: () => ({
      webRequest: { onBeforeRequest: (fn) => { guard = fn; } },
      fetch: (url, init) => follow(url, guard, init)
    }) },
    spawn: options.spawn ?? ((...args) => { launches.push(args); return { pid: 1, on() {}, unref() {} }; }),
    shell: { openPath: (...args) => { launches.push(args); } },
    quitToInstall: () => new Promise((resolve) => { finishQuit = () => resolve(context.startInstallerNow({ preventDefault() {} }, handover)); })
  };
  vm.createContext(context);
  vm.runInContext(source + "\nfunction status() { return updateStatus; }", context);
  return { context, requests, launches, served, writes, dir, advance, noInstaller: () => noInstaller,
    stream: () => ({ reads, cancelled }), finishQuit: () => finishQuit(),
    readerLocked: () => locked,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const releaseBody = (name = "setup-x64.exe") => ({
  url: "https://api.github.com/repos/RetroGorilla/splitpage/releases/123",
  html_url: "https://github.com/RetroGorilla/splitpage/releases/tag/v9.9.9",
  tag_name: "v9.9.9", draft: false, prerelease: false,
  assets: [{ ...asset(name, undefined, PAYLOAD.length), digest: "sha256:" + DIGEST }, asset("SHA256SUMS.txt")]
});

test("the default update API is the releases repository's latest release", () => {
  assert.equal(API, "https://api.github.com/repos/RetroGorilla/splitpage/releases/latest");
});

test("a release needs assets before it can be announced", () => {
  assert.equal(hasReleaseAssets([]), false);
  assert.equal(hasReleaseAssets(null), false);
  assert.equal(hasReleaseAssets({ length: 1 }), false);
  assert.equal(hasReleaseAssets([asset("Splitpage.exe")]), true);
});

test("versions order by their numbers, with missing parts as zero", () => {
  assert.equal(compareVersions("4.1.0", "4.0.9"), 1);
  assert.equal(compareVersions("4.0.9", "4.1.0"), -1);
  assert.equal(compareVersions("4.10.0", "4.9.0"), 1);
  assert.equal(compareVersions("4.1", "4.1.0"), 0);
  assert.equal(compareVersions(" 4.1.0 ", "4.1.0"), 0);
  assert.equal(compareVersions("4.1.0+build.7", "4.1.0"), 0);
  assert.equal(compareVersions("4.x.1", "4.0.1"), 0);
});

test("a prerelease comes before its release and prerelease parts order by semver rules", () => {
  assert.equal(compareVersions("4.0.0-beta.1", "4.0.0"), -1);
  assert.equal(compareVersions("4.0.0", "4.0.0-beta.1"), 1);
  assert.equal(compareVersions("4.0.0-beta.2", "4.0.0-beta.10"), -1);
  assert.equal(compareVersions("4.0.0-1", "4.0.0-beta"), -1);
  assert.equal(compareVersions("4.0.0-alpha", "4.0.0-beta"), -1);
  assert.equal(compareVersions("4.0.0-beta", "4.0.0-beta.1"), -1);
  assert.equal(compareVersions("4.0.0-beta.1", "4.0.0-beta.1"), 0);
});

test("feed downloads must name this repository's HTTPS release assets", () => {
  assert.equal(isAllowedDownloadHost(gh("setup.exe"), API), true);
  assert.equal(isAllowedDownloadHost(gh("SHA256SUMS.txt"), API), true);
  for (const url of [
    "https://github.com/a/b/releases/download/tag/setup.exe",
    "https://github.com/RetroGorilla/splitpage-fork/releases/download/tag/setup.exe",
    "https://github.com/RetroGorilla/splitpage/blob/main/setup.exe",
    "https://api.github.com/repos/RetroGorilla/splitpage/releases/assets/123",
    "https://objects.githubusercontent.com/x",
    "https://release-assets.githubusercontent.com/github-production-release-asset/123/setup.exe",
    "https://github.com.evil.test/RetroGorilla/splitpage/releases/download/tag/setup.exe",
    gh("setup.exe").replace("https:", "http:"),
    gh("setup.exe").replace("github.com", "user:pass@github.com"),
    gh("setup.exe").replace("github.com", "github.com:444"),
    gh("setup.exe") + "?redirect=https://evil.test",
    gh("setup.exe") + "#fragment",
    "https://github.com/RetroGorilla/splitpage/releases/download/tag/",
    "not a url", [gh("setup.exe")], null, 123
  ]) assert.equal(isAllowedDownloadHost(url, API), false, JSON.stringify(url));
});

test("feed URLs in another spelling, with encoded or dropped characters, or with path tricks are rejected", () => {
  const download = "https://github.com/RetroGorilla/splitpage/releases/download/";
  for (const url of [
    download + "v1%2F..%2F..%2F..%2F..%2Fother%2Frepo%2Freleases%2Fdownload%2Fv1/setup.exe",
    download + "v1/..%2F..%2F..%2Fsetup.exe",
    download + "v1/setup%5C..%5C..%5Csetup.exe",
    download + "v1/setup%2Eexe",
    download + "v1/setup.exe%00",
    download + "v1/setup.exe;x",
    download + "v1/x/../setup.exe",
    download + "v1/./setup.exe",
    download + "v1/set\nup.exe",
    download + "v1/set\tup.exe",
    download + "v1/setup.exe?",
    download + "v1/setup.exe#",
    download + "v1/setup.exe ",
    download + "v1/.setup.exe",
    "HTTPS://github.com/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://GITHUB.COM/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://github.com:443/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://@github.com/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://:@github.com/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https:github.com/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https:/github.com/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://github%2Ecom/RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://github.com./RetroGorilla/splitpage/releases/download/v1/setup.exe",
    "https://xn--gthub-n4a.com/RetroGorilla/splitpage/releases/download/v1/setup.exe"
  ]) assert.equal(isAllowedDownloadHost(url, API), false, JSON.stringify(url));
  const tag = "https://github.com/RetroGorilla/splitpage/releases/tag/";
  for (const url of [tag + "v1%2F..%2F..%2F..%2Fother", tag + "v1?", tag + "v1#", tag + "v1/../v2", tag + "v1%3Fx",
    "https://GitHub.com/RetroGorilla/splitpage/releases/tag/v1", "https://github.com:443/RetroGorilla/splitpage/releases/tag/v1"
  ]) assert.equal(isAllowedReleaseUrl(url, API), false, JSON.stringify(url));
  assert.equal(isAllowedDownloadHost("http://127.0.0.1:4567/files/../a.exe", LOCAL_API, true), false);
  assert.equal(isAllowedDownloadHost("http://127.0.0.1:4567/a.exe?", LOCAL_API, true), false);
});

test("a download may only pass through this repository's release URL and GitHub's asset host for this repository", () => {
  assert.equal(isAllowedDownloadHop(gh("setup.exe"), API), true);
  assert.equal(isAllowedDownloadHop(ASSET_HOST + "e3b64ee7-31cb-4259-b09f-4961b822767d", API), true);
  assert.equal(isAllowedDownloadHop(signed("e3b64ee7-31cb-4259-b09f-4961b822767d"), API), true);
  for (const url of [
    "https://evil.test/setup.exe",
    "https://github.com/login?return_to=x",
    "https://github.com/another/repo/releases/download/v1/setup.exe",
    "https://objects.githubusercontent.com/github-production-release-asset-2e65be/1349872068/x",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1/x",
    "https://release-assets.githubusercontent.com/github-production-release-asset/13498720689/x",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1349872068/",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1349872068/a/b",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1349872068/a%2F..%2F..%2F1%2Fb",
    "https://release-assets.githubusercontent.com/github-production-release-asset/1349872068/x/../../1/y",
    "https://release-assets.githubusercontent.com/other/1349872068/x",
    "https://release-assets.githubusercontent.com.evil.test/github-production-release-asset/1349872068/x",
    "https://evil-release-assets.githubusercontent.com/github-production-release-asset/1349872068/x",
    "https://release-assets.githubusercontent.co/github-production-release-asset/1349872068/x",
    "http://release-assets.githubusercontent.com/github-production-release-asset/1349872068/x",
    "https://user:pass@release-assets.githubusercontent.com/github-production-release-asset/1349872068/x",
    "https://release-assets.githubusercontent.com:8443/github-production-release-asset/1349872068/x",
    ASSET_HOST + "x#fragment",
    "http://127.0.0.1:4567/payload",
    [ASSET_HOST + "x"], { url: ASSET_HOST + "x" }, null, undefined, 1
  ]) assert.equal(isAllowedDownloadHop(url, API), false, JSON.stringify(url));
  assert.equal(isAllowedDownloadHop("http://127.0.0.1:4567/payload", LOCAL_API, true), true);
  assert.equal(isAllowedDownloadHop("http://127.0.0.1:4568/payload", LOCAL_API, true), false);
});

test("local feed URLs require the explicit test switch and the feed's own origin", () => {
  const url = "http://127.0.0.1:4567/files/a.exe";
  assert.equal(isAllowedDownloadHost(url, LOCAL_API), false);
  assert.equal(isAllowedDownloadHost(url, LOCAL_API, true), true);
  assert.equal(isAllowedDownloadHost(url, API, true), false);
  assert.equal(isAllowedDownloadHost(url, "not a url", true), false);
  assert.equal(isAllowedDownloadHost("http://127.0.0.1:4568/files/a.exe", LOCAL_API, true), false);
  assert.equal(isAllowedDownloadHost("https://api.github.com/a", API, true), false);
});

test("release links must name this repository's release page before being exposed", () => {
  const url = "https://github.com/RetroGorilla/splitpage/releases/tag/test-release";
  assert.equal(isAllowedReleaseUrl(url, API), true);
  for (const bad of [
    "javascript:alert(1)", "https://evil.test/r", [url], null,
    url.replace("splitpage/", "splitpage-fork/"),
    url.replace("github.com", "github.com.evil.test"),
    url.replace("github.com", "user@github.com"),
    url.replace("https:", "http:"), url + "?next=evil", url + "#fragment",
    "https://github.com/RetroGorilla/splitpage/releases/tag/"
  ]) assert.equal(isAllowedReleaseUrl(bad, API), false, JSON.stringify(bad));
  assert.equal(isAllowedReleaseUrl("http://127.0.0.1:4567/r", LOCAL_API), false);
  assert.equal(isAllowedReleaseUrl("http://127.0.0.1:4567/r", LOCAL_API, true), true);
});

test("the installer for this platform is picked, and its name, url and size are described", () => {
  const picked = pickUpdateAsset([asset("Splitpage-Setup-9.9.9.exe", undefined, 123), asset("Splitpage-9.9.9.dmg")], { platform: "win32", arch: "x64", apiUrl: API });
  assert.deepEqual(picked, { name: "Splitpage-Setup-9.9.9.exe", url: gh("Splitpage-Setup-9.9.9.exe"), size: 123, digest: null });
  assert.deepEqual(pickUpdateAsset([asset("Splitpage-9.9.9.dmg")], { platform: "darwin", arch: "arm64", apiUrl: API }).name, "Splitpage-9.9.9.dmg");
  assert.equal(pickUpdateAsset([asset("Splitpage-9.9.9.AppImage")], { platform: "linux", arch: "x64", apiUrl: API }).name, "Splitpage-9.9.9.AppImage");
  assert.equal(pickUpdateAsset([asset("Splitpage-Setup-9.9.9.exe", undefined, Number.NaN)], { platform: "win32", arch: "x64", apiUrl: API }).size, 0);
});

test("no installer is picked for an unknown platform or when none is safe", () => {
  assert.equal(pickUpdateAsset([asset("Splitpage.exe")], { platform: "aix", arch: "x64", apiUrl: API }), null);
  assert.equal(pickUpdateAsset(null, { platform: "win32", arch: "x64", apiUrl: API }), null);
  assert.equal(pickUpdateAsset([asset("../evil.exe"), asset(".hidden.exe"), asset("Splitpage.exe", "http://github.com/x.exe"), null], { platform: "win32", arch: "x64", apiUrl: API }), null);
  assert.equal(pickUpdateAsset([asset("Splitpage.zip")], { platform: "win32", arch: "x64", apiUrl: API }), null);
});

test("an installer naming this architecture wins, and two of them pick nothing", () => {
  const both = [asset("Splitpage-Setup-x64.exe"), asset("Splitpage-Setup-arm64.exe")];
  assert.equal(pickUpdateAsset(both, { platform: "win32", arch: "arm64", apiUrl: API }).name, "Splitpage-Setup-arm64.exe");
  assert.equal(pickUpdateAsset(both, { platform: "win32", arch: "x64", apiUrl: API }).name, "Splitpage-Setup-x64.exe");
  assert.equal(pickUpdateAsset([asset("Splitpage-x64.exe"), asset("Splitpage-x64-portable.exe")], { platform: "win32", arch: "x64", apiUrl: API }), null);
});

test("without one for this architecture, a single neutral installer is picked and another architecture's never is", () => {
  assert.equal(pickUpdateAsset([asset("Splitpage-Setup.exe"), asset("Splitpage-Setup-x64.exe")], { platform: "win32", arch: "arm64", apiUrl: API }).name, "Splitpage-Setup.exe");
  assert.equal(pickUpdateAsset([asset("Splitpage-Setup-x64.exe")], { platform: "win32", arch: "arm64", apiUrl: API }), null);
  assert.equal(pickUpdateAsset([asset("Splitpage-a.exe"), asset("Splitpage-b.exe")], { platform: "win32", arch: "arm64", apiUrl: API }), null);
  assert.equal(pickUpdateAsset([asset("Splitpagex64.exe")], { platform: "win32", arch: "arm64", apiUrl: API }).name, "Splitpagex64.exe");
});

test("the checksums file is found by name on an allowed host", () => {
  const sums = asset("SHA256SUMS.txt");
  assert.equal(findChecksumsAsset([asset("a.exe"), sums], API), sums);
  assert.equal(findChecksumsAsset([asset("sha256sums")], API).name, "sha256sums");
  assert.equal(findChecksumsAsset([asset("SHA256SUMS.txt", "http://evil.test/SHA256SUMS.txt")], API), null);
  assert.equal(findChecksumsAsset([asset("SHA256SUMS.md")], API), null);
  assert.equal(findChecksumsAsset(null, API), null);
});

test("the checksum for an asset is read from its line, by base name, in lower case", () => {
  const text = [
    "0".repeat(64) + "  other.exe",
    HASH.toUpperCase() + " *dist/Splitpage-Setup.exe",
    "not a line"
  ].join("\r\n");
  assert.equal(checksumFor(text, "Splitpage-Setup.exe"), HASH);
  assert.equal(checksumFor(text, "missing.exe"), null);
  assert.equal(checksumFor(HASH + "  Splitpage-Setup.exe   ", "Splitpage-Setup.exe"), HASH);
  assert.equal(checksumFor("ab".repeat(31) + "  Splitpage-Setup.exe", "Splitpage-Setup.exe"), null);
});

test("an oversized checksums file gives no checksum", () => {
  const line = HASH + "  Splitpage-Setup.exe\n";
  assert.equal(checksumFor(line + "x".repeat(200000 - line.length), "Splitpage-Setup.exe"), HASH);
  assert.equal(checksumFor(line + "x".repeat(200001 - line.length), "Splitpage-Setup.exe"), null);
});

test("malformed release assets are rejected rather than coerced into download URLs", () => {
  const options = { platform: "win32", arch: "x64", apiUrl: API };
  for (const bad of [null, 1, "x", { name: ["setup-x64.exe"], browser_download_url: gh("setup-x64.exe") },
    asset("setup-x64.exe", [gh("setup-x64.exe")]), asset("setup-x64.exe", { url: gh("setup-x64.exe") })]) {
    assert.equal(pickUpdateAsset([bad], options), null);
    assert.equal(hasReleaseAssets([bad], API), false);
  }
  for (const url of [[gh("SHA256SUMS.txt")], { url: gh("SHA256SUMS.txt") }, null, 1]) {
    const checksum = asset("SHA256SUMS.txt", url);
    assert.equal(findChecksumsAsset([checksum], API), null);
    assert.equal(hasReleaseAssets([asset("setup-x64.exe"), checksum], API), false);
  }
  const release = {
    url: "https://api.github.com/repos/RetroGorilla/splitpage/releases/123",
    html_url: "https://github.com/RetroGorilla/splitpage/releases/tag/test-release",
    tag_name: "test-release", draft: false, prerelease: false,
    assets: [asset("setup-x64.exe"), asset("SHA256SUMS.txt")]
  };
  assert.equal(hasReleaseAssets(release.assets, API), true);
  assert.equal(hasReleaseAssets([asset("notes.txt", "https://evil.test/notes.txt")], API), false);
});

test("release input compiles as unknown and a raw checksum result requires narrowing", () => {
  const fixture = "desktop/update-release-input-check.ts";
  const source = `import type { pickUpdateAsset as PickAsset, findChecksumsAsset as FindAsset } from "./update-release.ts";
declare const pick: typeof PickAsset;
declare const find: typeof FindAsset;
const assets: unknown[] = [null, 1, "x", { name: ["setup-x64.exe"], browser_download_url: ["https://github.com/a"], size: "10" }];
const picked = pick(assets, { platform: "win32", arch: "x64", apiUrl: "https://api.github.com" });
if (picked) { const name: string = picked.name; const url: string = picked.url; const size: number = picked.size; }
const raw = find(assets, "https://api.github.com");
`;
  const diagnostics = (text) => compileFixtures({ [fixture]: text }, { config: "tsconfig.desktop.json" }).diagnostics();
  assert.deepEqual(diagnostics(source).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")), []);
  const broken = source + "raw.browser_download_url;";
  const errors = diagnostics(broken);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 18046);
  assert.ok(errors[0].file.fileName.replaceAll("\\", "/").endsWith("/" + fixture));
  assert.equal(errors[0].start, source.length);
  assert.equal(errors[0].length, 3);
});

test("unsafe release JSON follows the failed-check status path without fetching assets", async () => {
  for (const patch of [
    { html_url: "javascript:alert(1)" },
    { html_url: [releaseBody().html_url] },
    { html_url: "https://github.com/another/repo/releases/tag/test-release" },
    { assets: [asset("setup-x64.exe"), asset("SHA256SUMS.txt", [gh("SHA256SUMS.txt")])] },
    { assets: [asset("setup-x64.exe", "https://github.com/another/repo/releases/download/tag/setup.exe")] }
  ]) {
    const flow = updateFlow({ ...releaseBody(), ...patch });
    try {
      await flow.context.checkForUpdate();
      const status = flow.context.status();
      assert.equal(status.checking, false);
      assert.equal(status.updateAvailable, false);
      assert.equal(status.canInstall, false);
      assert.equal(status.releaseUrl, null);
      assert.ok(status.error);
      assert.equal((await flow.context.downloadUpdate()).ok, false);
      assert.deepEqual(flow.requests, [API]);
    } finally { flow.cleanup(); }
  }
});

test("a cleared installer slot during quit never invokes a native installer", async () => {
  for (const platform of ["win32", "darwin"]) {
    const flow = updateFlow(releaseBody(), platform);
    try {
      vm.runInContext('updateFile = { path: "installer" }; updateStatus.download.state = "ready";', flow.context);
      flow.context.fs = { ...fs, existsSync: () => true };
      const installing = flow.context.runUpdateInstaller();
      vm.runInContext("updateFile = null;", flow.context);
      flow.finishQuit();
      const result = await installing;
      assert.equal(result.ok, false);
      assert.equal(result.error, "not-downloaded");
      assert.equal(flow.noInstaller(), 1, "files handed over would be dropped");
      assert.deepEqual(flow.launches, []);
    } finally { flow.cleanup(); }
  }
});

function runningFromUpdates(flow, name) {
  const updates = path.join(flow.dir, "updates"), mount = path.join(flow.dir, "mount");
  for (const folder of [updates, mount]) fs.mkdirSync(folder);
  const image = path.join(updates, name), execPath = path.join(mount, "splitpage");
  fs.writeFileSync(image, "old");
  fs.writeFileSync(path.join(updates, "leftover"), "");
  fs.writeFileSync(execPath, "");
  flow.context.app.isPackaged = true;
  Object.assign(flow.context.process.env, { APPIMAGE: image, APPDIR: mount });
  flow.context.process.execPath = execPath;
  return { updates, image };
}

for (const fails of [false, true]) {
  test("an AppImage run from the download folder survives a download that " + (fails ? "fails" : "succeeds"), async () => {
    const flow = updateFlow(releaseBody(), "win32", {}, { readError: fails });
    try {
      const { updates, image } = runningFromUpdates(flow, "Splitpage-0.9.AppImage");
      await flow.context.checkForUpdate();
      assert.equal((await flow.context.downloadUpdate()).ok, !fails);
      assert.equal(fs.readFileSync(image, "utf8"), "old");
      assert.deepEqual(fs.readdirSync(updates).sort(), ["Splitpage-0.9.AppImage", ...(fails ? [] : ["setup-x64.exe"])]);
    } finally { flow.cleanup(); }
  });
}

const imageName = "Splitpage.AppImage";

for (const [failure, options, message] of [
  ["read failure", { readError: true }, /injected read failure/],
  ["checksum mismatch", { checksum: HASH }, /does not match the checksum/]
]) test("a " + failure + " leaves the same-named running AppImage intact", async () => {
  const flow = updateFlow(releaseBody(imageName), "linux", {}, { ...options, installerName: imageName });
  try {
    const { updates, image } = runningFromUpdates(flow, imageName);
    fs.chmodSync(image, 0o751);
    const mode = fs.statSync(image).mode;
    await flow.context.checkForUpdate();
    const result = await flow.context.downloadUpdate();
    assert.equal(result.error, "download-failed");
    assert.match(result.message, message);
    assert.equal(fs.readFileSync(image, "utf8"), "old");
    assert.equal(fs.statSync(image).mode, mode);
    assert.deepEqual(fs.readdirSync(updates), [imageName]);
    assert.equal((await flow.context.runUpdateInstaller()).error, "not-downloaded");
  } finally { flow.cleanup(); }
});

test("a verified download with the running AppImage's name stays separate until installation", async () => {
  const flow = updateFlow(releaseBody(imageName), "linux", {}, { installerName: imageName });
  try {
    const { image, updates } = runningFromUpdates(flow, imageName);
    fs.chmodSync(image, 0o751);
    const mode = fs.statSync(image).mode;
    fs.linkSync(image, path.join(flow.dir, "witness"));
    await flow.context.checkForUpdate();
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    assert.equal(flow.context.status().download.verified, true);
    const { path: staged, image: original, digest } = vm.runInContext("updateFile", flow.context);
    assert.equal(original.target, fs.realpathSync(image));
    assert.equal(digest, DIGEST);
    assert.equal(path.dirname(staged), updates);
    assert.notEqual(staged, image);
    assert.deepEqual(fs.readFileSync(staged), PAYLOAD);
    assert.equal(fs.readFileSync(image, "utf8"), "old");
    assert.equal(fs.statSync(image).mode, mode);
    assert.equal(fs.readFileSync(path.join(flow.dir, "witness"), "utf8"), "old");
  } finally { flow.cleanup(); }
});

test("an installer macOS cannot open is reported before the app quits", async () => {
  const flow = updateFlow(releaseBody(), "darwin");
  const steps = [];
  try {
    vm.runInContext('updateFile = { path: "Splitpage.AppImage" }; updateStatus.download.state = "ready";', flow.context);
    flow.context.fs = { ...fs, existsSync: () => true };
    flow.context.shell = { openPath: async () => "no application is set to open it" };
    flow.context.dialog = { showErrorBox: (title, detail) => steps.push(detail) };
    let inWillQuit = false;
    flow.context.app = { quit: () => { if (!inWillQuit) steps.push("quit"); }, releaseSingleInstanceLock: () => steps.push("release") };
    const installing = flow.context.runUpdateInstaller();
    // why: Electron runs microtasks before it leaves will-quit, and ignores a quit asked for until then
    queueMicrotask(() => { inWillQuit = true; });
    setImmediate(() => { inWillQuit = false; });
    flow.finishQuit();
    await installing;
    for (let turn = 0; turn < 3; turn++) await new Promise(setImmediate);
    assert.equal(steps.length, 3);
    assert.equal(steps[0], "release");
    assert.match(steps[1], /no application is set to open it[\s\S]*Splitpage\.AppImage/);
    assert.equal(steps[2], "quit");
  } finally { flow.cleanup(); }
});

test("an installer that cannot start answers could-not-run and raises nothing later", async () => {
  const flow = updateFlow(releaseBody(), "win32", {}, { spawn: (_file, args, options) => spawn(notThere, args, options) });
  try {
    await flow.context.checkForUpdate();
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    const install = flow.context.runUpdateInstaller();
    flow.finishQuit();
    const result = await install;
    assert.equal(result.ok, false);
    assert.equal(result.error, "could-not-run");
    await new Promise((resolve) => setTimeout(resolve, 200));
  } finally { flow.cleanup(); }
});

test("a program that does start is left running and reported as started", () => {
  startDetached((_file, args, options) => spawn(process.execPath, ["-e", ""], options), "ignored");
});

test("Linux hands the installer the verified digest and the original AppImage identity at quit", async () => {
  const installerName = "Splitpage-9.9.9.AppImage";
  const body = releaseBody();
  body.assets[0] = { ...asset(installerName, undefined, PAYLOAD.length), digest: "sha256:" + DIGEST };
  const flow = updateFlow(body, "linux", {}, { installerName });
  try {
    const { image, updates } = runningFromUpdates(flow, "Splitpage.AppImage");
    const original = fs.statSync(image, { bigint: true });
    await flow.context.checkForUpdate();
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    const download = path.join(updates, installerName);
    fs.truncateSync(download);
    fs.renameSync(image, path.join(flow.dir, "previous"));
    fs.writeFileSync(image, "manual");
    let handed;
    flow.context.installWhileQuitting = (_event, _deps, update) => { handed = update; return { ok: true }; };
    const installing = flow.context.runUpdateInstaller();
    flow.finishQuit();
    assert.equal((await installing).ok, true);
    assert.equal(handed.path, download);
    assert.equal(handed.digest, DIGEST);
    assert.equal(handed.image.target, fs.realpathSync(image));
    assert.equal(handed.image.stat.ino, original.ino);
    assert.notEqual(handed.image.stat.ino, fs.statSync(image, { bigint: true }).ino);
  } finally { flow.cleanup(); }
});

test("a valid repository release downloads and launches its verified installer after quit", async () => {
  const flow = updateFlow(releaseBody());
  try {
    await flow.context.checkForUpdate();
    assert.equal(flow.context.status().canInstall, true);
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    assert.equal(flow.context.status().download.verified, true);
    const installing = flow.context.runUpdateInstaller();
    assert.equal(flow.launches.length, 0);
    flow.finishQuit();
    assert.equal((await installing).ok, true);
    assert.equal(flow.launches.length, 1);
    assert.equal(path.basename(flow.launches[0][0]), "setup-x64.exe");
    assert.deepEqual(flow.requests, [API, gh("setup-x64.exe"), gh("SHA256SUMS.txt")]);
  } finally { flow.cleanup(); }
});

test("an installer or checksum redirected away from GitHub's asset host for this repository is never fetched or launched", async () => {
  for (const [from, to] of [
    [gh("setup-x64.exe"), "https://evil.test/setup-x64.exe"],
    [gh("setup-x64.exe"), "https://release-assets.githubusercontent.com/github-production-release-asset/1/installer"],
    [gh("SHA256SUMS.txt"), "https://evil.test/SHA256SUMS.txt"]
  ]) {
    const flow = updateFlow(releaseBody(), "win32", { [from]: to });
    try {
      await flow.context.checkForUpdate();
      assert.equal(flow.context.status().canInstall, true);
      const result = await flow.context.downloadUpdate();
      assert.equal(result.ok, false, to);
      assert.equal(result.error, "download-failed");
      assert.equal(flow.context.status().download.state, "failed");
      assert.ok(!flow.served.includes(to), JSON.stringify(flow.served));
      assert.equal((await flow.context.runUpdateInstaller()).error, "not-downloaded");
      assert.deepEqual(flow.launches, []);
    } finally { flow.cleanup(); }
  }
});

test("an installer and checksum served through GitHub's asset host for this repository are verified and launched", async () => {
  const flow = updateFlow(releaseBody(), "win32", {
    [gh("setup-x64.exe")]: signed("installer-1"),
    [gh("SHA256SUMS.txt")]: signed("sums-1")
  });
  try {
    await flow.context.checkForUpdate();
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    assert.equal(flow.context.status().download.verified, true);
    assert.deepEqual(flow.served, [API, gh("setup-x64.exe"), signed("installer-1"), gh("SHA256SUMS.txt"), signed("sums-1")]);
    const installing = flow.context.runUpdateInstaller();
    flow.finishQuit();
    assert.equal((await installing).ok, true);
    assert.equal(flow.launches.length, 1);
  } finally { flow.cleanup(); }
});

test("CDN URLs must already be canonical, including signed URLs", () => {
  for (const url of [
    signed("installer-1").replace("https:", "HTTPS:"),
    signed("installer-1").replace("release-assets", "RELEASE-assets"),
    signed("installer-1").replace(".com/", ".com:443/"),
    signed("installer-1").replace("https://", "https://@"),
    ASSET_HOST + "x/../installer-1", ASSET_HOST + "./installer-1",
    ASSET_HOST + "installer\n-1", ASSET_HOST + "installer%2D1",
    signed("installer-1") + "#", " " + signed("installer-1")
  ]) assert.equal(isAllowedDownloadHop(url, API), false, url);
});

test("an allowed CDN hop cannot redirect the installer or checksum to a disallowed hop", async () => {
  for (const name of ["setup-x64.exe", "SHA256SUMS.txt"]) {
    const cdn = signed(name === "setup-x64.exe" ? "installer-1" : "sums-1");
    const disallowed = "https://evil.test/" + name;
    const flow = updateFlow(releaseBody(), "win32", { [gh(name)]: cdn, [cdn]: disallowed });
    try {
      await flow.context.checkForUpdate();
      assert.equal((await flow.context.downloadUpdate()).error, "download-failed");
      assert.ok(flow.served.includes(cdn));
      assert.ok(!flow.served.includes(disallowed));
      assert.equal((await flow.context.runUpdateInstaller()).error, "not-downloaded");
      assert.deepEqual(flow.launches, []);
      assert.equal(fs.existsSync(path.join(flow.dir, "updates", "setup-x64.exe")), false);
    } finally { flow.cleanup(); }
  }
});

for (const [label, change] of [
  ["installer file name", (body) => { body.assets[0].browser_download_url = gh("another-x64.exe"); }],
  ["checksum file name", (body) => { body.assets[1].browser_download_url = gh("another.txt"); }],
  ["installer tag", (body) => { body.assets[0].browser_download_url = gh("setup-x64.exe").replace("v9.9.9/", "v9.9.8/"); }],
  ["checksum tag", (body) => { body.assets[1].browser_download_url = gh("SHA256SUMS.txt").replace("v9.9.9/", "v9.9.8/"); }],
  ["missing release tag", (body) => { body.name = "9.9.9"; delete body.tag_name; }]
]) test("release metadata refuses a mismatched " + label + " before downloading", async () => {
  const body = releaseBody();
  change(body);
  const flow = updateFlow(body);
  try {
    await flow.context.checkForUpdate();
    assert.equal(flow.context.status().canInstall, false);
    assert.ok(flow.context.status().error);
    assert.equal((await flow.context.downloadUpdate()).ok, false);
    assert.deepEqual(flow.requests, [API]);
  } finally { flow.cleanup(); }
});

async function refusedDownload(body, options, message, inspect = () => {}) {
  const flow = updateFlow(body, "win32", {}, options);
  try {
    await flow.context.checkForUpdate();
    assert.equal(flow.context.status().canInstall, true);
    const result = await flow.context.downloadUpdate();
    assert.equal(result.error, "download-failed");
    assert.match(result.message, message);
    assert.equal(flow.context.status().download.state, "failed");
    assert.equal(fs.existsSync(path.join(flow.dir, "updates", "setup-x64.exe")), false);
    assert.equal((await flow.context.runUpdateInstaller()).error, "not-downloaded");
    assert.deepEqual(flow.launches, []);
    inspect(flow);
  } finally { flow.cleanup(); }
}

test("an API digest mismatch refuses and removes an installer even when its published checksum matches", async () => {
  const body = releaseBody();
  body.assets[0].digest = "sha256:" + HASH;
  await refusedDownload(body, {}, /does not match.*digest/, (flow) => {
    assert.deepEqual(Buffer.concat(flow.writes), PAYLOAD);
  });
});

for (const digest of [undefined, null, "", "sha256:abc", "sha512:" + DIGEST, "sha256:" + "g".repeat(64), ["sha256:" + DIGEST]]) {
  test("a missing or malformed API digest is refused: " + JSON.stringify(digest), async () => {
    const body = releaseBody();
    body.assets[0].digest = digest;
    await refusedDownload(body, {}, /no valid.*digest/);
  });
}

test("a published checksum mismatch removes the complete installer even when its API digest matches", async () => {
  await refusedDownload(releaseBody(), { checksum: HASH }, /does not match the checksum/, (flow) => {
    assert.deepEqual(Buffer.concat(flow.writes), PAYLOAD);
  });
});

test("a missing published checksum removes the complete installer even when its API digest matches", async () => {
  const body = releaseBody();
  body.assets.pop();
  await refusedDownload(body, {}, /no published checksum/);
});

for (const size of [PAYLOAD.length - 1, PAYLOAD.length + 1]) {
  test("Content-Length cannot override a metadata size of " + size, async () => {
    const body = releaseBody();
    body.assets[0].size = size;
    await refusedDownload(body, { contentLength: String(PAYLOAD.length) }, /does not match.*release size/, (flow) => {
      assert.equal(flow.writes.length, 0);
      assert.equal(flow.stream().reads, 0);
      assert.equal(flow.context.status().download.total, size);
    });
  });
}

test("a body longer than metadata is cancelled before writing the excess or reading another chunk", async () => {
  const body = releaseBody();
  body.assets[0].size = 6;
  await refusedDownload(body, { chunks: [Buffer.from("test "), Buffer.from("installer"), Buffer.from("extra")] }, /exceeds.*release size/, (flow) => {
    assert.deepEqual(flow.stream(), { reads: 2, cancelled: true });
    assert.deepEqual(Buffer.concat(flow.writes), Buffer.from("test "));
    assert.equal(flow.context.status().download.total, 6);
  });
});

test("a body shorter than metadata without Content-Length is refused and removed", async () => {
  const body = releaseBody();
  body.assets[0].size = PAYLOAD.length + 1;
  await refusedDownload(body, {}, /cut short/);
});

test("short writes are retried until the verified installer is complete on disk", async () => {
  const flow = updateFlow(releaseBody(), "win32", {}, { writeLimit: 1 });
  try {
    await flow.context.checkForUpdate();
    assert.equal((await flow.context.downloadUpdate()).ok, true);
    assert.deepEqual(fs.readFileSync(path.join(flow.dir, "updates", "setup-x64.exe")), PAYLOAD);
    assert.equal(flow.writes.length, PAYLOAD.length);
    assert.equal(flow.context.status().download.verified, true);
    assert.equal(flow.context.status().download.received, PAYLOAD.length);
    assert.equal(flow.readerLocked(), false);
    assert.equal(flow.stream().cancelled, false);
  } finally { flow.cleanup(); }
});

test("a write making no progress refuses and removes the installer instead of marking it verified", async () => {
  await refusedDownload(releaseBody(), { writeLimit: 0, writeErrorOnCall: 2 }, /could not be written completely/, (flow) => {
    assert.equal(flow.readerLocked(), false);
    assert.equal(flow.stream().cancelled, true);
    assert.notEqual(flow.context.status().download.verified, true);
  });
});

for (const [label, options] of [
  ["open", { openError: true }],
  ["write", { writeErrorOnCall: 2, chunks: [PAYLOAD.subarray(0, 5), PAYLOAD.subarray(5)] }],
  ["read", { readError: true }],
  ["write when cancellation also fails", { writeErrorOnCall: 1, cancelError: true }]
]) test("a failed " + label + " cancels the unfinished body and leaves no reader lock or installer", async () => {
  await refusedDownload(releaseBody(), options, /injected (open|write|read) failure/, (flow) => {
    assert.equal(flow.stream().cancelled, true);
    assert.equal(flow.readerLocked(), false);
    assert.notEqual(flow.context.status().download.verified, true);
    if (options.writeErrorOnCall === 2) assert.deepEqual(Buffer.concat(flow.writes), PAYLOAD.subarray(0, 5));
  });
});

const PENDING = Symbol("pending");
async function settled(promise) {
  let idle;
  // why: every timer the download uses is faked, so once the event loop has nothing left to run
  // the promise can never settle, however slow the machine is
  const drained = new Promise((resolve) => { idle = () => resolve(PENDING); process.once("beforeExit", idle); });
  try { return await Promise.race([promise, drained]); } finally { process.off("beforeExit", idle); }
}
async function until(ready, what) {
  let wake;
  try {
    await settled(new Promise((resolve) => { wake = () => { if (ready()) resolve(); }; waiters.add(wake); wake(); }));
  } finally { waiters.delete(wake); }
  assert.ok(ready(), what);
}
const TEN_MINUTES = 10 * 60_000;

test("an update check that gets no answer gives up and reports the failure", async () => {
  const flow = updateFlow(releaseBody(), "win32", {}, { stallCheck: true });
  try {
    const checking = flow.context.checkForUpdate();
    await until(() => flow.requests.length === 1, "the check asked for the release");
    flow.advance(TEN_MINUTES);
    assert.notEqual(await settled(checking), PENDING, "the check is still waiting");
    const status = flow.context.status();
    assert.equal(status.checking, false);
    assert.match(status.error, /timed out/);
    assert.equal(status.canInstall, false);
  } finally { flow.cleanup(); }
});

test("a download that stops receiving data fails, removes the partial installer, and the next try downloads again", async () => {
  const chunks = [PAYLOAD.subarray(0, 5), PAYLOAD.subarray(5)];
  const flow = updateFlow(releaseBody(), "win32", {}, {
    chunks, pace: (attempt, index) => attempt === 1 && index === 1 ? new Promise(() => {}) : null
  });
  const partial = path.join(flow.dir, "updates", "setup-x64.exe");
  try {
    await flow.context.checkForUpdate();
    const first = flow.context.downloadUpdate();
    await until(() => flow.writes.length === 1, "the first chunk was written");
    assert.equal(fs.existsSync(partial), true);
    assert.equal(flow.context.downloadUpdate(), first, "a second request joins the running download");
    flow.advance(TEN_MINUTES);
    const failed = await settled(first);
    assert.notEqual(failed, PENDING, "the stalled download is still waiting");
    assert.equal(failed.error, "download-failed");
    assert.match(failed.message, /stopped receiving data/);
    assert.equal(flow.context.status().download.state, "failed");
    assert.equal(fs.existsSync(partial), false);
    assert.equal(flow.readerLocked(), false);

    const again = await settled(flow.context.downloadUpdate());
    assert.notEqual(again, PENDING, "the retry is still waiting");
    assert.equal(again.ok, true);
    assert.equal(flow.requests.filter((url) => url === gh("setup-x64.exe")).length, 2);
    assert.deepEqual(fs.readFileSync(partial), PAYLOAD);
    assert.equal(flow.context.status().download.verified, true);
  } finally { flow.cleanup(); }
});

test("a slow download that keeps receiving data finishes, however long it takes in total", async () => {
  const chunks = [...PAYLOAD].map((byte) => Buffer.from([byte]));
  const gates = [];
  const flow = updateFlow(releaseBody(), "win32", {}, {
    chunks, pace: () => new Promise((resolve) => gates.push(resolve))
  });
  try {
    await flow.context.checkForUpdate();
    const downloading = flow.context.downloadUpdate();
    for (let i = 0; i <= chunks.length; i++) {
      await until(() => gates.length > i, "read " + i + " was asked for");
      flow.advance(50_000);
      gates[i]();
    }
    const result = await settled(downloading);
    assert.notEqual(result, PENDING, "the download is still waiting");
    assert.equal(result.ok, true, result.message);
    assert.ok(chunks.length * 50_000 > TEN_MINUTES);
    assert.equal(flow.context.status().download.verified, true);
  } finally { flow.cleanup(); }
});

let failed = 0;
for (const c of cases) {
  try { await c.fn(); console.log("ok   " + c.name); } catch (e) { failed++; console.log("FAIL " + c.name + "\n     " + (e && e.stack || e)); }
}
if (failed) { console.log(failed + " FAILED"); process.exit(1); }
console.log("ALL PASS (" + cases.length + ")");
