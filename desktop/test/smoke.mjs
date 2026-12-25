"use strict";

import { execFileSync, fork, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { isMain } from "../../tools/main-module.mjs";
import { hookNames, leakedHooks } from "../../tools/release-hooks.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function modalShownExpr(id) {
  return "(function(){ var m = document.getElementById(" + JSON.stringify(id) + "); if (!m || m.hidden) return false;" +
    " var open = document.querySelectorAll('.modal-backdrop:not([hidden])');" +
    " return open.length > 0 && open[open.length - 1] === m; })()";
}

function parseCliArgs(argv) {
  const out = { exe: null, onlyTarget: null, onlyGroup: null, shard: null, hookFree: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--exe") out.exe = argv[++i];
    if (argv[i] === "--hook-free") out.hookFree = true;
    if (argv[i] === "--only-target") out.onlyTarget = argv[++i];
    if (argv[i] === "--only-group") out.onlyGroup = argv[++i];
    if (argv[i] === "--shard") out.shard = parseShard(argv[++i]);
  }
  return out;
}

export function parseShard(value) {
  const m = /^(\d+)\/(\d+)$/.exec(value || "");
  const shard = m && { index: Number(m[1]), total: Number(m[2]) };
  if (!shard || shard.index < 1 || shard.index > shard.total) throw new Error("--shard needs an index/total with 1 <= index <= total");
  return shard;
}

export function inShard(position, shard) {
  return !shard || position % shard.total === shard.index - 1;
}

const IS_WINDOWS = process.platform === "win32";

function devElectronExe() {
  const pkgDir = path.join(DESKTOP_DIR, "node_modules", "electron");
  const distDir = path.join(pkgDir, "dist");
  try {
    const recorded = fs.readFileSync(path.join(pkgDir, "path.txt"), "utf8").trim();
    if (recorded) return path.join(distDir, recorded);
  } catch { }
  if (IS_WINDOWS) return path.join(distDir, "electron.exe");
  if (process.platform === "darwin") return path.join(distDir, "Electron.app", "Contents", "MacOS", "Electron");
  return path.join(distDir, "electron");
}

function resolveTargets(exeOverride) {
  if (exeOverride) {
    const abs = path.resolve(exeOverride);
    return [{ name: "custom:" + path.basename(abs), kind: "packaged", exe: abs }];
  }
  const targets = [];
  const devExe = devElectronExe();
  if (fs.existsSync(devExe)) targets.push({ name: "dev", kind: "dev", exe: devExe, appPath: DESKTOP_DIR });
  if (IS_WINDOWS) {
    for (const [prefix, dist, variant] of [["packaged", "dist", "release"], ["test-packaged", "dist-test", "test"]]) {
      const x64Exe = path.join(DESKTOP_DIR, dist, "win-unpacked", "Splitpage.exe");
      if (fs.existsSync(x64Exe)) targets.push({ name: prefix + "-x64", kind: "packaged", variant, exe: x64Exe });
      const arm64Exe = path.join(DESKTOP_DIR, dist, "win-arm64-unpacked", "Splitpage.exe");
      if (fs.existsSync(arm64Exe)) {
        if (process.arch === "arm64") targets.push({ name: prefix + "-arm64", kind: "packaged", variant, exe: arm64Exe });
        else targets.push({ name: prefix + "-arm64", kind: "packaged", variant, exe: arm64Exe,
          cannotRun: "an arm64 build cannot start on this " + process.arch + " host — run it on the ARM machine" });
      }
    }
  }
  return targets;
}

function platformFlagsFor(target) {
  if (target.kind === "dev" && process.platform === "linux") return ["--no-sandbox"];
  return [];
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function fetchJson(url, opts, timeoutMs) {
  const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs || 8000) });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, ok: res.ok, headers: res.headers, body };
}

async function portClosed(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: host || "127.0.0.1" });
    const done = (closed) => { try { socket.destroy(); } catch {} resolve(closed); };
    socket.once("connect", () => done(false));
    socket.once("error", () => done(true));
    socket.setTimeout(1500, () => done(true));
  });
}

class CDPConn {
  constructor(wsUrl, opts) {
    this.wsUrl = wsUrl;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
    this.sendTimeoutMs = (opts && opts.sendTimeoutMs) || 20000;
    this.closed = false;
  }

  async open(connectTimeoutMs) {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("CDP connect timeout after " + (connectTimeoutMs || 8000) + "ms"));
      }, connectTimeoutMs || 8000);
      const onOpen = () => { cleanup(); resolve(); };
      const onErr = (e) => { cleanup(); reject(new Error("CDP socket error: " + (e && e.message || e))); };
      const cleanup = () => {
        clearTimeout(timer);
        this.ws.removeEventListener("open", onOpen);
        this.ws.removeEventListener("error", onErr);
      };
      this.ws.addEventListener("open", onOpen);
      this.ws.addEventListener("error", onErr);
    });
    this.ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data)); } catch { return; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error("CDP " + (msg.error.message || JSON.stringify(msg.error))));
        else resolve(msg.result);
      } else if (msg.method) {
        const cbs = this.listeners.get(msg.method);
        if (cbs) cbs.slice().forEach((cb) => { try { cb(msg.params); } catch {} });
      }
    });
    const onGone = (why) => {
      this.closed = true;
      const err = new Error("CDP connection closed: " + why);
      for (const [, entry] of this.pending) entry.reject(err);
      this.pending.clear();
    };
    this.ws.addEventListener("close", (ev) => onGone("close (code " + ev.code + ")"));
    this.ws.addEventListener("error", (e) => onGone("error (" + (e && e.message || "unknown") + ")"));
  }

  send(method, params) {
    if (this.closed) return Promise.reject(new Error("CDP connection already closed (" + method + ")"));
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error("CDP socket not open (" + method + ")"));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("CDP timeout after " + this.sendTimeoutMs + "ms waiting for " + method));
      }, this.sendTimeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); }
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  close() { try { if (this.ws) this.ws.close(); } catch {} }
}

let hookFreeRun = false;

async function evalPage(cdp, expression, opts) {
  opts = opts || {};
  if (hookFreeRun && hookNames(expression).length) {
    const violation = "a hook-free group drove a test hook (" + hookNames(expression).join(", ") + ")";
    record("hook-free run: " + violation, false, expression.slice(0, 200));
    throw new Error(violation + " -- expr: " + expression.slice(0, 200));
  }
  const params = {
    expression,
    awaitPromise: opts.awaitPromise !== false,
    returnByValue: true,
    allowUnsafeEvalBlockedByCSP: true
  };
  if (opts.userGesture) params.userGesture = true;
  const res = await cdp.send("Runtime.evaluate", params);
  if (res.exceptionDetails) {
    const ex = res.exceptionDetails.exception;
    const msg = (ex && (ex.description || ex.value)) || JSON.stringify(res.exceptionDetails);
    throw new Error("page eval failed: " + msg + " -- expr: " + expression.slice(0, 200));
  }
  return res.result ? res.result.value : undefined;
}

async function poll(cdp, expression, timeoutMs, intervalMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  let last;
  while (Date.now() < deadline) {
    try {
      last = await evalPage(cdp, expression);
      if (last) return last;
    } catch { }
    await sleep(intervalMs || 250);
  }
  throw new Error("timed out waiting for: " + expression + " (last value: " + JSON.stringify(last) + ")");
}

async function waitForRows(cdp, timeoutMs) {
  return poll(cdp, "document.querySelectorAll('#rows > *').length", timeoutMs || 20000);
}

async function waitForCdpReady(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const { body } = await fetchJson(`http://127.0.0.1:${port}/json/version`);
      if (body && body.webSocketDebuggerUrl) return body;
    } catch (e) { lastErr = e; }
    await sleep(300);
  }
  throw new Error("CDP never came up on port " + port + (lastErr ? " (" + lastErr.message + ")" : ""));
}

function parseTabIdFromUrl(url) {
  if (typeof url !== "string") return null;
  const m = /[?&]tab=([^&]+)/.exec(url);
  return m ? decodeURIComponent(m[1]) : null;
}

async function findTargetsByKind(port) {
  const { body } = await fetchJson(`http://127.0.0.1:${port}/json`);
  const list = Array.isArray(body) ? body : [];
  const isPage = (t) => t.type === "page" && t.webSocketDebuggerUrl && !/^devtools:/.test(t.url || "");
  const tabStripTargets = list.filter((t) => isPage(t) && (t.url || "").indexOf("splitpage://tabstrip/") === 0);
  const tabTargets = list
    .filter((t) => isPage(t) && (t.url || "").indexOf("splitpage://app/index.html") === 0)
    .map((t) => Object.assign({}, t, { tabId: parseTabIdFromUrl(t.url) }));
  return { tabStripTargets, tabTargets };
}

async function findPageTarget(port, timeoutMs, opts) {
  opts = opts || {};
  const wantTabId = opts.tabId || null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const { tabTargets } = await findTargetsByKind(port);
      const candidates = wantTabId ? tabTargets.filter((t) => t.tabId === wantTabId) : tabTargets;
      if (candidates.length) return candidates[0];
    } catch { }
    await sleep(300);
  }
  throw new Error("no page target appeared on port " + port + (wantTabId ? " for tabId=" + wantTabId : ""));
}

async function tabIdOfTarget(cdp) {
  return evalPage(cdp, "(window.__desktopTest && window.__desktopTest.tabId) || null");
}

async function connectTab(app, tabId) {
  const t = await findPageTarget(app.port, 30000, { tabId });
  const cdp = new CDPConn(t.webSocketDebuggerUrl);
  await cdp.open();
  return cdp;
}

async function shell(cdp, op, args) {
  return evalPage(cdp, "window.splitpageDesktop.__testShell(" + JSON.stringify(op) + ", " + JSON.stringify(args === undefined ? null : args) + ")");
}

function parseDraftFile(p) {
  if (!fs.existsSync(p)) return null;
  const text = fs.readFileSync(p, "utf8");
  const nl = text.indexOf("\n");
  const line1 = nl === -1 ? text : text.slice(0, nl);
  const rest = nl === -1 ? "" : text.slice(nl + 1);
  let header = null, state = null;
  try { header = JSON.parse(line1); } catch { }
  try { state = JSON.parse(rest); } catch { }
  return { header, state, bytes: Buffer.byteLength(text, "utf8") };
}

function readDraftDirs(userDataDir) {
  const draftsRoot = path.join(userDataDir, "drafts");
  const out = {};
  if (!fs.existsSync(draftsRoot)) return out;
  for (const ent of fs.readdirSync(draftsRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    if (ent.name === "corrupt" || ent.name.indexOf(".trash-") === 0 || ent.name.indexOf(".tmp-") === 0) continue;
    const tabDir = path.join(draftsRoot, ent.name);
    let files;
    try { files = fs.readdirSync(tabDir); } catch { continue; }
    out[ent.name] = {
      dir: tabDir,
      current: parseDraftFile(path.join(tabDir, "current.draft")),
      previous: parseDraftFile(path.join(tabDir, "previous.draft")),
      baseFiles: files.filter((f) => /^base-[0-9a-f]{12}\.json$/.test(f))
    };
  }
  return out;
}

function readSession(userDataDir) {
  const p = path.join(userDataDir, "drafts", "session.json");
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

async function typeOver(cdp, fieldExpr, text) {
  const ready = await evalPage(cdp, "(function(){ var el = " + fieldExpr + "; if (!el) return false; el.focus(); " +
    "if (el instanceof HTMLInputElement) el.select(); else getSelection().selectAllChildren(el); return document.activeElement === el; })()");
  if (!ready) return false;
  await cdp.send("Input.insertText", { text });
  return true;
}

function editLastCell(cdp, marker) {
  return typeOver(cdp, "Array.from(document.querySelectorAll('#rows .cell-editable[data-field=\"visualText\"]')).pop()", marker);
}

async function addMarkerRow(cdp, marker) {
  const countExpr = "document.querySelectorAll('#rows .cell-editable[data-field=\"visualText\"]').length";
  let before = await evalPage(cdp, countExpr);
  for (let settle = Date.now() + 10000; Date.now() < settle;) {
    await new Promise((r) => setTimeout(r, 600));
    const now = await evalPage(cdp, countExpr);
    if (now === before) break;
    before = now;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    await evalPage(cdp, "(function(){ var b = document.querySelector('.add-row-btn'); if (b) b.click(); return true; })()", { awaitPromise: false });
    const added = await poll(cdp, countExpr + " > " + before, 4000).then(() => true, () => false);
    if (added) break;
    const now = await evalPage(cdp, countExpr);
    if (now > before) break;
    if (now < before) before = now;
  }
  await poll(cdp, countExpr + " > " + before, 2000);
  const ok = await editLastCell(cdp, marker);
  await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
  return ok;
}

async function flushDraft(cdp) {
  return evalPage(cdp, "window.__desktopTest.drafts.flushNow()");
}

async function draftStatusFor(cdp, tabId) {
  return evalPage(cdp, "window.splitpageDesktop.__testDraftStatus(" + (tabId ? JSON.stringify(tabId) : "") + ")");
}

function markerExpr(marker) {
  return "(function(){ var s = window.__splitpageFormats.state(); if (!s || !s.rows) return false; " +
    "return s.rows.some(function(r){ return (r.visualText || '').indexOf(" + JSON.stringify(marker) + ") !== -1; }); })()";
}
async function markerPresent(cdp, marker) {
  return evalPage(cdp, markerExpr(marker));
}
async function waitForMarker(cdp, marker, timeoutMs) {
  return poll(cdp, markerExpr(marker), timeoutMs || 20000).catch(() => false);
}

async function dialogsSeen(cdp) {
  const info = await evalPage(cdp, "window.splitpageDesktop.getSessionInfo()");
  return (info && typeof info.testDialogsSeen === "number") ? info.testDialogsSeen : 0;
}
async function waitForDialogAnswered(cdp, before, timeoutMs) {
  return poll(cdp, "window.splitpageDesktop.getSessionInfo().then(function(i){ return i && i.testDialogsSeen > " + before + "; })", timeoutMs || 10000)
    .catch(() => false);
}

async function isDirty(cdp) {
  return evalPage(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()");
}

async function toastContaining(cdp, substr, timeoutMs) {
  return poll(cdp, "(function(){ var t = document.querySelectorAll('.toast'); for (var i = 0; i < t.length; i++) { " +
    "if (t[i].textContent.indexOf(" + JSON.stringify(substr) + ") !== -1) return t[i].textContent; } return null; })()",
    timeoutMs || 20000).catch(() => null);
}

function crashRenderer(cdp) {
  return fireEval(cdp, "window.splitpageDesktop.__testCrashRenderer()", { awaitPromise: false });
}

function newHexId() { return crypto.randomBytes(16).toString("hex"); }

function writeDesktopStateFile(userDataDir, state) {
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.writeFileSync(path.join(userDataDir, "desktop-state.json"), JSON.stringify(state), "utf8");
}

function readDesktopStateFile(userDataDir) {
  const p = path.join(userDataDir, "desktop-state.json");
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; }
}

async function dirtyTabForTest(cdp) {
  await evalPage(cdp, "window.__desktopTest.markDirtyForTest(); true", { awaitPromise: false });
  await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
}

async function fireShell(cdp, op, args) {
  const expr = "window.splitpageDesktop.__testShell(" + JSON.stringify(op) + "," + JSON.stringify(args === undefined ? null : args) + ")";
  await fireEval(cdp, expr, { awaitPromise: false });
}

async function pollNode(fn, timeoutMs, intervalMs) {
  const deadline = Date.now() + (timeoutMs || 15000);
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch { }
    await sleep(intervalMs || 250);
  }
  throw new Error("pollNode: timed out (last value: " + JSON.stringify(last) + ")");
}

async function connectTarget(t) {
  const cdp = new CDPConn(t.webSocketDebuggerUrl);
  await cdp.open();
  return cdp;
}

async function pollShellState(cdp, predicate, timeoutMs) {
  return pollNode(async () => {
    const listing = await shell(cdp, "listTargets", {});
    return predicate(listing) ? listing : null;
  }, timeoutMs || 15000);
}

async function setupTwoDirtyWindows(target, opts) {
  const app = await launchApp(target, opts);
  await waitForRows(app.cdp, 20000);
  const tab1Id = await tabIdOfTarget(app.cdp);

  const tab2Id = await shell(app.cdp, "createTab", {});
  const cdp2 = await connectTab(app, tab2Id);
  await waitForRows(cdp2, 20000);

  const tab3Id = await shell(app.cdp, "createTab", {});
  const cdp3 = await connectTab(app, tab3Id);
  await waitForRows(cdp3, 20000);
  const window2Id = await shell(app.cdp, "moveTabToWindow", { tabId: tab3Id, windowId: null });

  const listing = await shell(app.cdp, "listTargets", {});
  const window1 = listing.windows.find((w) => w.tabs.some((t) => t.tabId === tab1Id));

  return {
    app, tab1Id, tab2Id, tab3Id,
    window1Id: window1 ? window1.windowId : null,
    window2Id,
    cdp1: app.cdp, cdp2, cdp3
  };
}

function randDocId() { return "d" + crypto.randomBytes(16).toString("hex"); }

function fileHomeKey(p) {
  const resolved = path.resolve(p);
  return "file:" + (IS_WINDOWS ? resolved.toLowerCase() : resolved);
}

function randSnapId(prefix) {
  return (prefix || "s") + crypto.randomBytes(6).toString("hex");
}

function historyMeta(overrides) {
  var now = Date.now();
  return Object.assign({
    id: randSnapId(), label: "snap", at: new Date(now).toISOString(), atMs: now,
    by: "smoke", rows: 1, title: "Doc", sizeBytes: 0, kind: "snapshot"
  }, overrides || null);
}

async function historyCall(cdp, method, args) {
  var argsJson = (args || []).map(function (a) { return JSON.stringify(a === undefined ? null : a); }).join(",");
  return evalPage(cdp, "window.splitpageDesktop." + method + "(" + argsJson + ")");
}

async function historyCallRejects(cdp, method, args) {
  try { await historyCall(cdp, method, args); return false; } catch { return true; }
}

function historyDirOnDisk(userDataDir) { return path.join(userDataDir, "history"); }
function historyShaHex(text) { return crypto.createHash("sha256").update(text, "utf8").digest("hex"); }
function historyBodyPathOnDisk(userDataDir, sha) {
  return path.join(historyDirOnDisk(userDataDir), "bodies", "sha256", sha.slice(0, 2), sha);
}
function readHistoryIndexOnDisk(userDataDir, name) {
  try { return JSON.parse(fs.readFileSync(path.join(historyDirOnDisk(userDataDir), name || "index.json"), "utf8")); }
  catch { return null; }
}
function historyBucketOnDisk(userDataDir, bucket) {
  const idx = readHistoryIndexOnDisk(userDataDir);
  return idx && idx.buckets ? idx.buckets[bucket] || null : null;
}
function writeHistoryFormatOnDisk(userDataDir, version) {
  var dir = historyDirOnDisk(userDataDir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "FORMAT"), String(version) + "\n", "utf8");
}
function seedHistoryV2OnDisk(userDataDir, buckets, opts) {
  const o = opts || {};
  const dir = historyDirOnDisk(userDataDir);
  fs.mkdirSync(path.join(dir, "bodies", "sha256"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bodies", "FORMAT"), "1\n", "utf8");
  const doc = { formatVersion: 2, buckets: {}, trash: [] };
  for (const bucket of Object.keys(buckets)) {
    const snapshots = buckets[bucket].map(({ meta, body }) => {
      const sha = historyShaHex(body);
      const file = historyBodyPathOnDisk(userDataDir, sha);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body, "utf8");
      return Object.assign({}, meta, { sizeBytes: Buffer.byteLength(body, "utf8"), sha });
    });
    doc.buckets[bucket] = { title: snapshots[snapshots.length - 1].title || "", lastOpenedAt: Date.now(), snapshots };
  }
  fs.writeFileSync(path.join(dir, o.file || "index.json"), JSON.stringify(doc), "utf8");
  writeHistoryFormatOnDisk(userDataDir, o.format || "2");
  return doc;
}

function historyV1SnapText(meta, stateJson) {
  return "splitpage-snapshot 1\n" + JSON.stringify(meta) + "\n" + stateJson;
}
function writeHistoryV1Snap(folder, meta, stateJson) {
  const m = Object.assign({}, meta, { sizeBytes: Buffer.byteLength(stateJson, "utf8") });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "s-" + m.id + ".snap"), historyV1SnapText(m, stateJson), "utf8");
  return m;
}
function seedHistoryV1Folders(root) {
  const docA = randDocId(), docB = randDocId();
  const body = (tag) => JSON.stringify({ rows: [{ id: "r1", text: "ünïcödé " + tag }], title: tag });
  const snap = (folder, id, atMs, extra) =>
    writeHistoryV1Snap(folder, historyMeta(Object.assign({ id, atMs, label: "L " + id, title: "" }, extra)), body(id));
  const a = path.join(root, "docs", "d-" + docA);
  const aList = [snap(a, "a01", 1000, { title: "Alpha 1" }), snap(a, "a02", 2000, { title: "Alpha" })];
  fs.writeFileSync(path.join(a, "index.json"), JSON.stringify({ formatVersion: 1, docId: docA, title: "Alpha", lastOpenedAt: 5000, snapshots: aList }), "utf8");
  fs.writeFileSync(path.join(a, ".tmp-0123456789ab-index.json"), "{\"formatVersion\":1,\"do", "utf8");
  const b = path.join(root, "docs", "d-" + docB);
  snap(b, "b01", 1500, { title: "Beta" });
  fs.writeFileSync(path.join(b, "index.json"), "{\"formatVersion\":1,\"docId\":\"" + docB + "\",\"tit", "utf8");
  const older = path.join(root, "older");
  const oList = [snap(older, "o01", 10, { kind: "legacy", legacyId: "k1" })];
  fs.writeFileSync(path.join(older, "index.json"), JSON.stringify({ formatVersion: 1, migratedAt: 0, expiresAt: 0, snapshots: oList }), "utf8");
  return { docA, docB };
}
function historyTreeDigest(dir) {
  const out = {};
  (function walk(d) {
    let names;
    try { names = fs.readdirSync(d); } catch { return; }
    for (const name of names) {
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(dir, p).split(path.sep).join("/")] = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  })(dir);
  return out;
}
function historyV1Digest(root) {
  return JSON.stringify({ docs: historyTreeDigest(path.join(root, "docs")), older: historyTreeDigest(path.join(root, "older")) });
}

async function sendSecondInstanceTo(target, userDataDir, filePath) {
  const port = await freePort();
  const flags = [...platformFlagsFor(target), `--remote-debugging-port=${port}`];
  const args = target.kind === "dev" ? [target.appPath, ...flags, filePath] : [...flags, filePath];
  const env = { ...process.env, SPLITPAGE_USER_DATA: userDataDir, SPLITPAGE_TEST: "1", SPLITPAGE_NO_UPDATE_CHECK: "1" };
  const proc = spawn(target.exe, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  await waitForExit(proc, 15000);
}

async function spawnAttempt(target, opts, userDataDir, port) {
  const env = { ...process.env, SPLITPAGE_USER_DATA: userDataDir, SPLITPAGE_TEST: "1" };
  if (opts.allowUpdateCheck) delete env.SPLITPAGE_NO_UPDATE_CHECK;
  else env.SPLITPAGE_NO_UPDATE_CHECK = "1";
  if (opts.updateApi) env.SPLITPAGE_UPDATE_API = opts.updateApi;
  if (opts.env) Object.assign(env, opts.env);
  env.SPLITPAGE_TEST = "1";

  let dialogsPath = null;
  if (opts.dialogs) {
    dialogsPath = path.join(userDataDir, "test-dialogs-" + Date.now() + ".json");
    fs.writeFileSync(dialogsPath, JSON.stringify(opts.dialogs));
    env.SPLITPAGE_TEST_DIALOGS = dialogsPath;
  }

  const flags = [...platformFlagsFor(target), `--remote-debugging-port=${port}`, ...(opts.flags || [])];
  const fixtures = opts.fixtures || [];

  const args = target.kind === "dev"
    ? [target.appPath, ...flags, ...fixtures]
    : [...flags, ...fixtures];

  const proc = spawn(target.exe, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stderr = "";
  proc.stdout.on("data", (d) => { stdout += d; });
  proc.stderr.on("data", (d) => { stderr += d; });
  let spawnErr = null;
  proc.on("error", (e) => { spawnErr = e; });

  await sleep(150);
  if (spawnErr) throw new Error("failed to spawn " + target.exe + ": " + spawnErr.message);

  return { proc, dialogsPath, getStdout: () => stdout, getStderr: () => stderr };
}

async function launchApp(target, opts) {
  opts = opts || {};
  const userDataDir = opts.userDataDir || fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  if (!opts.userDataDir) fs.mkdirSync(userDataDir, { recursive: true });

  const maxAttempts = opts.skipCdp ? 1 : 2;
  let lastErr = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const port = await freePort();
    const { proc, dialogsPath, getStdout, getStderr } = await spawnAttempt(target, opts, userDataDir, port);

    if (opts.skipCdp) {
      return {
        target, proc, port, userDataDir, dialogsPath, cdp: null, browserWsUrl: null,
        label: opts.label || "launch", getStdout, getStderr
      };
    }

    try {
      const verInfo = await waitForCdpReady(port, 30000);
      const pageTarget = await findPageTarget(port, 30000);
      const cdp = new CDPConn(pageTarget.webSocketDebuggerUrl);
      await cdp.open();
      return {
        target, proc, port, userDataDir, dialogsPath, cdp,
        browserWsUrl: verInfo.webSocketDebuggerUrl,
        label: opts.label || "launch",
        getStdout, getStderr
      };
    } catch (e) {
      lastErr = e;
      killPid(proc.pid);
      await waitForExit(proc, 10000);
      if (attempt >= maxAttempts) {
        throw new Error("launchApp: CDP never came up after " + attempt + " attempt(s) on " + target.name + ": " + (lastErr && lastErr.message || lastErr), { cause: e });
      }
    }
  }
  throw lastErr || new Error("launchApp: exhausted attempts with no error recorded");
}

function waitForExit(proc, timeoutMs) {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const onExit = () => { if (!done) { done = true; resolve(true); } };
    proc.once("exit", onExit);
    setTimeout(() => { if (!done) { done = true; proc.removeListener("exit", onExit); resolve(false); } }, timeoutMs);
  });
}

function win32ProcessesMatching(substrings) {
  const needles = substrings.map((s) => s.replace(/'/g, "''"));
  const conditions = needles.map((n) => `$_.CommandLine -like '*${n}*'`).join(" -or ");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and (${conditions}) } | Select-Object -ExpandProperty ProcessId`;
  const buf = Buffer.from(script, "utf16le");
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", buf.toString("base64")], { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  } catch {
    return [];
  }
}

function posixProcessTable() {
  if (fs.existsSync("/proc")) {
    const rows = [];
    let entries;
    try { entries = fs.readdirSync("/proc"); } catch { return rows; }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      let cmdline;
      try { cmdline = fs.readFileSync(`/proc/${entry}/cmdline`, "utf8"); } catch { continue; }
      cmdline = cmdline.replace(/\0/g, " ").trim();
      let ppid = 0;
      try {
        const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8");
        const after = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\s+/);
        ppid = Number(after[1]) || 0;
      } catch { }
      rows.push({ pid: Number(entry), ppid, cmdline });
    }
    return rows;
  }
  try {
    const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").map((line) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      return m ? { pid: Number(m[1]), ppid: Number(m[2]), cmdline: m[3] } : null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

function psProcessesMatching(substrings) {
  if (IS_WINDOWS) return win32ProcessesMatching(substrings);
  const needles = substrings.map((s) => s.toLowerCase()).filter(Boolean);
  if (!needles.length) return [];
  return posixProcessTable()
    .filter((p) => p.cmdline && needles.some((n) => p.cmdline.toLowerCase().includes(n)))
    .map((p) => String(p.pid));
}

function killPid(pid) {
  if (!pid || pid <= 1) return;
  if (IS_WINDOWS) {
    try { execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", timeout: 10000 }); } catch {}
    return;
  }
  const byParent = new Map();
  for (const p of posixProcessTable()) {
    if (!byParent.has(p.ppid)) byParent.set(p.ppid, []);
    byParent.get(p.ppid).push(p.pid);
  }
  const tree = [];
  const walk = (id) => {
    for (const child of byParent.get(id) || []) {
      if (child === id || tree.includes(child)) continue;
      tree.push(child);
      walk(child);
    }
  };
  walk(pid);
  for (const id of tree.reverse()) { try { process.kill(id, "SIGKILL"); } catch {} }
  try { process.kill(pid, "SIGKILL"); } catch {}
}

function getMainWindowHandle(pid) {
  try {
    const out = execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).MainWindowHandle`
    ], { encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"] });
    const n = parseInt(String(out).trim(), 10);
    return Number.isFinite(n) ? n : -1;
  } catch { return -1; }
}

async function fireEval(cdp, expression, opts) {
  try {
    await Promise.race([evalPage(cdp, expression, opts), sleep(5000)]);
  } catch { }
}

async function closeBrowserGracefully(app) {
  try {
    const conn = new CDPConn(app.browserWsUrl, { sendTimeoutMs: 6000 });
    await conn.open(5000);
    await conn.send("Browser.close").catch(() => {});
    conn.close();
    return true;
  } catch { return false; }
}

async function waitForNoProcesses(userDataDir, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let left = psProcessesMatching([userDataDir]);
  while (left.length && Date.now() < deadline) {
    await sleep(200);
    left = psProcessesMatching([userDataDir]);
  }
  return left;
}

const ENDS_DIRTY = "the case ends with a dirty tab, and test mode answers the unsaved-changes prompt Cancel";
const ENDS_FILE_GONE = "the case ends with a tab whose file was deleted, which asks before closing (#258), and test mode answers Cancel";

async function teardown(app, tag, opts) {
  opts = opts || {};
  const notes = [];
  try { app.cdp && app.cdp.close(); } catch {}
  const expected = !!opts.expectForceKill;
  if (app.cdp && !expected) await closeBrowserGracefully(app);
  let exited = await waitForExit(app.proc, expected ? 500 : 12000);
  if (!exited) {
    if (expected) notes.push("force-killed by design: " + opts.expectForceKill);
    else {
      notes.push("did not exit after Browser.close; force-killed via killPid");
      unexpectedForceKills.push(tag || "(untagged teardown)");
    }
    killPid(app.proc.pid);
    exited = await waitForExit(app.proc, 30000);
    if (!exited) notes.push("process still reported alive after the force-kill");
  }
  const leftover = await waitForNoProcesses(app.userDataDir, 3000);
  if (leftover.length) {
    notes.push("leftover processes after teardown: " + leftover.join(","));
    leftover.forEach(killPid);
    const stillThere = await waitForNoProcesses(app.userDataDir, 3000);
    if (stillThere.length) notes.push("still present after forced cleanup: " + stillThere.join(","));
  }
  if (tag) {
    record(tag + ": clean teardown, no orphaned processes",
      !notes.some((n) => n.indexOf("leftover") === 0 || n.indexOf("still present") !== -1 || n.indexOf("still reported alive") !== -1),
      notes.join("; "));
    const stderrText = (app.getStderr && app.getStderr()) || "";
    const uncaught = /\[splitpage-test\] uncaught/.test(stderrText);
    record(tag + ": no main-process crash (stderr has no \"[splitpage-test] uncaught\")",
      !uncaught, uncaught ? stderrText.slice(-2000) : "");
    if (opts.expectExitCode !== undefined) {
      record(tag + ": exit code is " + opts.expectExitCode,
        app.proc.exitCode === opts.expectExitCode,
        "exitCode=" + app.proc.exitCode + " signal=" + app.proc.signalCode);
    }
    if (opts.expectSignal !== undefined) {
      record(tag + ": killed by " + opts.expectSignal,
        app.proc.signalCode === opts.expectSignal,
        "exitCode=" + app.proc.exitCode + " signal=" + app.proc.signalCode);
    }
  }
  return notes;
}

async function crashApp(app) {
  killPid(app.proc.pid);
  const exited = await waitForExit(app.proc, 30000);
  try { app.cdp && app.cdp.close(); } catch {}
  return exited;
}

function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch {} }

let totalChecks = 0, passedChecks = 0;
let groupsRun = 0, groupsRegistered = 0, groupsStarted = 0, groupsSkipped = 0;
let currentGroup = null;
const groupsWithoutChecks = [];
const groupNames = new Set();
const failureLines = [];
const skippedLines = [];
const unexpectedForceKills = [];

function record(name, ok, detail) {
  totalChecks++;
  if (ok) passedChecks++;
  const line = (ok ? "PASS" : "FAIL") + " - " + name + (detail ? " :: " + detail : "");
  console.log(line);
  if (!ok) failureLines.push(name + (detail ? " :: " + detail : ""));
}

function skip(name, reason) {
  skippedLines.push(name + " :: " + reason);
  console.log("SKIP - " + name + " :: " + reason);
}

const WINDOWS_ONLY = "Windows-only probe (PowerShell/Win32), this run is on " + process.platform;
const HOOK_GROUP = "drives a test hook that release builds leave out; the full smoke runs it on the dev target and the test package";

async function guarded(name, fn) {
  try {
    await fn();
  } catch (e) {
    record(name, false, "exception: " + (e && e.message ? e.message : String(e)));
  }
}

function splitpageFixtureText(title, rowPairs) {
  const rows = rowPairs.map(([visual, audio]) => ({
    visualText: "<p>" + visual + "</p>",
    audioText: "<p>" + audio + "</p>"
  }));
  return JSON.stringify({ title, rows }, null, 2);
}

function writeFixture(dir, name, title, rowPairs) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, splitpageFixtureText(title, rowPairs), "utf8");
  return p;
}

async function caseBootAndSecurity(target) {
  const tag = target.name + " boot+security";
  let app = null;
  try {
    app = await launchApp(target, { label: "boot" });
    const cdp = app.cdp;

    const url = await poll(cdp, "location.href !== 'about:blank' && location.href", 15000).catch(() => "about:blank");
    record(tag + ": origin is splitpage://app/index.html with a tabId",
      /^splitpage:\/\/app\/index\.html\?tab=[0-9a-f]{32}$/.test(url), url);

    const isDesktop = await evalPage(cdp, "!!(window.splitpageDesktop && window.splitpageDesktop.isDesktop)");
    record(tag + ": window.splitpageDesktop.isDesktop", isDesktop === true);

    await guarded(tag + ": #rows populated", async () => {
      const n = await waitForRows(cdp, 20000);
      record(tag + ": #rows populated", n > 0, "rows=" + n);
    });

    const health = await evalPage(cdp, "fetch('/api/health').then(function(r){return r.status;})");
    record(tag + ": fetch('/api/health') is 404 in local mode", health === 404, "status=" + health);

    const updateStatus = await evalPage(cdp, "fetch('update-status.json').then(function(r){return r.json();})");
    record(tag + ": update-status.json parses with desktop:true", !!updateStatus && updateStatus.desktop === true, JSON.stringify(updateStatus));

    const title = await evalPage(cdp, "document.title");
    record(tag + ": document.title contains 'Splitpage'", typeof title === "string" && title.indexOf("Splitpage") !== -1, title);

    await guarded(tag + ": no service worker registered", async () => {
      const outcome = await evalPage(cdp,
        "navigator.serviceWorker.getRegistrations().then(function(r){return {ok:true,length:r.length};})" +
        ".catch(function(e){return {ok:false,length:0,error:String(e && e.message || e)};})");
      const noSw = !!outcome && outcome.length === 0;
      record(tag + ": no service worker registered", noSw, JSON.stringify(outcome));
    });

    await guarded(tag + ": writeFile('bogus-id', ...) rejects", async () => {
      const writeRejected = await evalPage(cdp,
        "(async function(){ try { await window.splitpageDesktop.writeFile('bogus-id','x'); return false; } catch(e){ return true; } })()");
      record(tag + ": writeFile('bogus-id', ...) rejects", writeRejected === true);
    });

    await guarded(tag + ": in-window navigation to https:// is blocked", async () => {
      await evalPage(cdp, "try { location.href = 'https://example.com/'; } catch(e){}", { awaitPromise: false });
      await sleep(1500);
      const hrefAfterNav = await evalPage(cdp, "location.href");
      record(tag + ": in-window navigation to https:// is blocked", typeof hrefAfterNav === "string" && hrefAfterNav.indexOf("splitpage://app/") === 0, hrefAfterNav);
    });

    await guarded(tag + ": window.open(https://...)", async () => {
      const beforeTargets = (await fetchJson(`http://127.0.0.1:${app.port}/json`)).body || [];
      const beforePages = beforeTargets.filter((t) => t.type === "page").length;
      const openReturnedNull = await evalPage(cdp, "window.open('https://example.com/') === null");
      await sleep(1500);
      const afterTargets = (await fetchJson(`http://127.0.0.1:${app.port}/json`)).body || [];
      const afterPages = afterTargets.filter((t) => t.type === "page").length;
      record(tag + ": window.open(https://...) returns null", openReturnedNull === true);
      record(tag + ": window.open(https://...) opens no new Electron target", afterPages === beforePages, `before=${beforePages} after=${afterPages}`);
    });

    await guarded(tag + ": static allowlist", async () => {
      const nonAllowlisted = await evalPage(cdp, "fetch('splitpage://app/server/server.ts').then(function(r){return r.status;})");
      record(tag + ": server/server.ts is not on the static allowlist (404)", nonAllowlisted === 404, "status=" + nonAllowlisted);

      const traversalToNonAllowlisted = await evalPage(cdp, "fetch('splitpage://app/../../server/server.ts').then(function(r){return r.status;})");
      record(tag + ": '../..' traversal to a non-allowlisted file is refused (404)", traversalToNonAllowlisted === 404, "status=" + traversalToNonAllowlisted);

      const versionViaDots = await evalPage(cdp, "fetch('splitpage://app/../../VERSION').then(function(r){return r.status;})");
      record(tag + ": '../../VERSION' resolves onto the (intentionally allowlisted) /VERSION entry", versionViaDots === 200, "status=" + versionViaDots + " -- VERSION is in STATIC_ALLOWLIST by design, so this is expected, not a traversal escape");
    });
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseIncompleteLink(target, fixturesDir) {
  const tag = target.name + " incomplete link warning";
  let app = null;
  try {
    const fixture = writeFixture(fixturesDir, "incomplete-link.splitpage", "Incomplete link", [
      ["Visual", '<a href="https://">Incomplete link</a>']
    ]);
    app = await launchApp(target, { label: "incomplete-link", fixtures: [fixture] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "document.title === 'Incomplete link — Splitpage'", 15000);
    await evalPage(cdp, "document.getAnimations().forEach(function(a){a.finish();}); true");
    // why: Opening the file leaves its "Opened" toast in #toast-host for ~2.8 s; it would hide the warning's exact text.
    await evalPage(cdp, "document.querySelectorAll('#toast-host .toast-dismiss').forEach(function(b){b.click();}); true");
    const hostClear = await poll(cdp, "document.getElementById('toast-host').children.length === 0", 3000).catch(() => false);
    record(tag + ": the file-opened toast is gone before the click", hostClear === true);
    const before = (await externalOpens(cdp)).length;
    const point = await evalPage(cdp,
      "(function(){ var c = document.querySelector('#rows .audio-cell .cell-editable'); " +
      "var a = document.createElement('a'); a.href = 'https://'; a.textContent = 'Incomplete link'; " +
      "a.id = 'incomplete-link'; c.replaceChildren(a); a.scrollIntoView({block:'center'}); " +
      "var r = a.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2}; })()");
    const modifiers = process.platform === "darwin" ? 4 : 2;
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1, modifiers });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1, modifiers });
    const wording = "That link could not be opened — its address is not complete.";
    const warned = await poll(cdp, "document.getElementById('toast-host').textContent === " + JSON.stringify(wording), 3000).catch(() => false);
    record(tag + ": the renderer shows the approved warning", warned === true);
    record(tag + ": no incomplete address reaches the shell", (await externalOpens(cdp)).length === before);
    await evalPage(cdp, "window.splitpageDesktop.openExternal('file:///C:/Windows/win.ini'); true");
    await evalPage(cdp, "window.splitpageDesktop.getSessionInfo()");
    record(tag + ": main still rejects file addresses", (await externalOpens(cdp)).length === before);
    await evalPage(cdp, "document.getElementById('incomplete-link').setAttribute('href','https://example.com/beat'); true");
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount: 1, modifiers });
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount: 1, modifiers });
    const opens = await waitForExternalOpens(cdp, before + 1, 3000);
    record(tag + ": a complete link still opens once through main", !!opens && opens.length === before + 1 && opens[before] === "https://example.com/beat");
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseFirstSaveTitle(target, fixturesDir) {
  const tag = target.name + " first-save title and version";
  const first = path.join(fixturesDir, "Headset ad V3.splitpage");
  const copy = path.join(fixturesDir, "Different name_v12.splitpage");
  let app = null;
  try {
    app = await launchApp(target, { label: "first-save-title", dialogs: [null, first, copy] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    // why: Rows can mount before first-run setup decides; native Save correctly refuses behind that wizard.
    await evalPage(cdp, "window.__onboarding.autoShowDecided()");
    await evalPage(cdp, "(function(){var m=document.getElementById('onboarding-modal');if(!m.hidden)m.querySelector('[data-onboard-action=skip]').click();return true;})()");
    record(tag + ": first-run setup is closed before starting a new script", await evalPage(cdp,
      "document.getElementById('onboarding-modal').hidden === true"));
    await evalPage(cdp, "document.querySelector('[data-newtab-action=new]').click(); true");
    await poll(cdp, "window.__splitpageFormats.state().title === 'Untitled Script'", 5000);
    const seen = await dialogsSeen(cdp);
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save')", { awaitPromise: false });
    const cancelled = await waitForDialogAnswered(cdp, seen);
    record(tag + ": cancelled first save reaches the native dialog", cancelled);
    record(tag + ": cancelled first save leaves title and tag alone", await evalPage(cdp,
      "window.__splitpageFormats.state().title === 'Untitled Script' && !window.__splitpageFormats.state().titleVersion && !window.__splitpageFormats.writtenOut()"));
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save')", { awaitPromise: false });
    const named = await poll(cdp, "window.__splitpageFormats.state().title === 'Headset ad' && window.__splitpageFormats.writtenOut()", 10000);
    record(tag + ": first Save uses the native chosen filename", !!named);
    record(tag + ": the shared title shows the small version tag in split view", await evalPage(cdp,
      "(function(){var e=document.getElementById('doc-version');return e && !e.hidden && e.textContent==='v3';})()"));
    await evalPage(cdp, "document.getElementById('btn-write').click(); true");
    await poll(cdp, "!document.getElementById('writer').hidden", 5000);
    record(tag + ": the shared title shows the same small version tag in the writer", await evalPage(cdp,
      "(function(){var e=document.getElementById('doc-version');return e && !e.hidden && e.textContent==='v3';})()"));
    await evalPage(cdp, "document.getElementById('wr-close').click(); true");
    const disk = JSON.parse(fs.readFileSync(first, "utf8"));
    record(tag + ": disk carries title, version and provenance", disk.title === "Headset ad" && disk.titleVersion === "v3" && disk.titleOrigin === "file");
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    await poll(cdp, "window.__splitpageFormats.state().titleVersion === 'v12'", 10000);
    const copied = JSON.parse(fs.readFileSync(copy, "utf8"));
    record(tag + ": Save As updates only the tag", copied.title === "Headset ad" && copied.titleVersion === "v12");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseOpenDialogFolder(target, fixturesDir) {
  const tag = target.name + " file dialogs: saved script folder survives restart";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-open-folder-"));
  const savedFolder = path.join(fixturesDir, "saved scripts");
  fs.mkdirSync(savedFolder);
  const original = writeFixture(fixturesDir, "folder-original.splitpage", "Folder original", [["Visual", "Audio"]]);
  const later = writeFixture(fixturesDir, "folder-later.splitpage", "Folder later", [["Later", "Audio"]]);
  const saved = path.join(savedFolder, "saved.splitpage");
  const defaultPathSeen = (running) => {
    const lines = [...running.getStdout().matchAll(/\[splitpage-test\] open-dialog (.+)/g)];
    return lines.length ? JSON.parse(lines[lines.length - 1][1]).defaultPath : null;
  };
  let app = null;
  try {
    app = await launchApp(target, { label: "open-folder-save", userDataDir, fixtures: [original], dialogs: [saved, null] });
    await waitForRows(app.cdp, 20000);
    await poll(app.cdp, "window.__splitpageFormats.state().title === 'Folder original'", 20000);
    await evalPage(app.cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    await pollNode(() => fs.existsSync(saved), 10000);
    const written = await poll(app.cdp, "window.__splitpageFormats.writtenOut() && window.__splitpageFormats.docFile().name === 'saved.splitpage'", 10000);
    record(tag + ": Save As writes the script", !!written && fs.existsSync(saved));
    await evalPage(app.cdp, "window.splitpageDesktop.openFileDialog()");
    record(tag + ": answered Open receives the saved folder as defaultPath", defaultPathSeen(app) === savedFolder, String(defaultPathSeen(app)));
    await teardown(app, tag + " before restart");
    app = null;

    app = await launchApp(target, { label: "open-folder-restart", userDataDir, fixtures: [later], dialogs: [null, null] });
    await waitForRows(app.cdp, 20000);
    const shown = (listing) => listing.windows[0].tabs.find((t) => t.tabId === listing.windows[0].activeTabId);
    const listing = await pollShellState(app.cdp, (l) => shown(l)?.title === "Folder later", 20000);
    // why: the restored tab behind has a page too, and the first page found may be that one
    app.cdp = await connectTab(app, shown(listing).tabId);
    await poll(app.cdp, "window.__splitpageFormats.state().title === 'Folder later'", 20000);
    await evalPage(app.cdp, "window.splitpageDesktop.clearRecents()");
    record(tag + ": shell and recents writes retain the saved folder on disk", readDesktopStateFile(userDataDir)?.lastSavedFolder === savedFolder);
    await evalPage(app.cdp, "window.splitpageDesktop.openFileDialog()");
    record(tag + ": saved folder still wins after restart and opening another script", defaultPathSeen(app) === savedFolder, String(defaultPathSeen(app)));
  } finally {
    if (app) await teardown(app, tag);
    rmrf(userDataDir);
  }
}

async function caseOpenSaveConflictExport(target, fixturesDir) {
  const tag = target.name + " open/save/conflict/save-as/export";
  const openTitle = "Opened — 🎬 Fixture";
  const fixturePath = writeFixture(fixturesDir, "case2-open.splitpage", openTitle,
    [["First shot — establishing 🎬", "Some narration — with an em dash"], ["Second shot 🚀", "More narration"]]);
  const savedTitle = "Saved in place — 🚀 New Title";
  const newSplitpagePath = path.join(fixturesDir, "case5-save-as.splitpage");
  const exportMdPath = path.join(fixturesDir, "case6-export.md");

  let app = null;
  try {
    app = await launchApp(target, {
      label: "open+save",
      fixtures: [fixturePath],
      dialogs: [newSplitpagePath, null, exportMdPath]
    });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);

    const stateTitle = await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(openTitle), 20000);
    record(tag + ": argv-opened file's title reaches state", !!stateTitle, "");
    const rowCount = await evalPage(cdp, "window.__splitpageFormats.state().rows.length");
    record(tag + ": argv-opened file's row count matches", rowCount === 2, "rows=" + rowCount);

    await typeOver(cdp, "document.getElementById('doc-title')", savedTitle);
    await evalPage(cdp, "window.__splitpageFormats.save()");
    let onDisk = null;
    for (let i = 0; i < 20 && onDisk === null; i++) {
      try { onDisk = JSON.parse(fs.readFileSync(fixturePath, "utf8")); } catch { await sleep(250); }
    }
    record(tag + ": save() writes the new title to disk, byte-exact non-ASCII", !!onDisk && onDisk.title === savedTitle, onDisk ? onDisk.title : "no parse");

    const beforeConflictBytes = fs.readFileSync(fixturePath);
    const st = fs.statSync(fixturePath);
    const bumped = new Date(st.mtime.getTime() + 5000);
    fs.utimesSync(fixturePath, bumped, bumped);
    await evalPage(cdp, "window.__splitpageFormats.save()");
    const conflictShown = await poll(cdp, "document.getElementById('file-conflict-modal') && document.getElementById('file-conflict-modal').hidden === false", 10000);
    record(tag + ": on-disk conflict shows #file-conflict-modal", !!conflictShown);
    const afterConflictBytes = fs.readFileSync(fixturePath);
    record(tag + ": conflicted file is left unchanged on disk", beforeConflictBytes.equals(afterConflictBytes));

    const dialogsBeforeRefusal = await dialogsSeen(cdp);
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    const refusalToast = await toastContaining(cdp, "Close the open dialog first.", 5000);
    await sleep(500);
    record(tag + ": Save As is refused behind the open conflict dialog, with a toast saying why",
      !!refusalToast && (await dialogsSeen(cdp)) === dialogsBeforeRefusal && !fs.existsSync(newSplitpagePath),
      "toast=" + JSON.stringify(refusalToast));

    const conflictCancelClicked = await evalPage(cdp, "(function(){ if (!" + modalShownExpr("file-conflict-modal") + ") return false; document.getElementById('file-conflict-cancel').click(); return true; })()");
    record(tag + ": the conflict dialog is still shown behind the refused Save As, and Cancel is clicked", conflictCancelClicked === true);
    const conflictClosed = await poll(cdp, "document.getElementById('file-conflict-modal').hidden === true", 5000).catch(() => false);
    record(tag + ": cancelling the conflict dialog closes it", !!conflictClosed);
    await poll(cdp, "document.querySelectorAll('.toast.error, .toast.warn').length === 0", 8000).catch(() => null);

    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    let saveAsOk = false;
    for (let i = 0; i < 30 && !saveAsOk; i++) {
      if (fs.existsSync(newSplitpagePath)) saveAsOk = true; else await sleep(250);
    }
    record(tag + ": Save As (answered dialog) writes the new file", saveAsOk);
    if (saveAsOk) {
      let parsed = null;
      try { parsed = JSON.parse(fs.readFileSync(newSplitpagePath, "utf8")); } catch {}
      record(tag + ": Save As file parses as a .splitpage document", !!parsed && Array.isArray(parsed.rows), parsed ? "" : "parse failed");
    }

    const problemToasts = "document.querySelectorAll('.toast.error, .toast.warn').length";
    const toastsBefore = await evalPage(cdp, problemToasts);
    const seenBeforeSaveAs = await dialogsSeen(cdp);
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    await waitForDialogAnswered(cdp, seenBeforeSaveAs);
    const toastsAfter = await evalPage(cdp, problemToasts);
    record(tag + ": cancelled Save As shows no error toast", toastsAfter === toastsBefore, `before=${toastsBefore} after=${toastsAfter}`);

    await evalPage(cdp, "window.__desktopTest.runMenuCommand('export-md')", { awaitPromise: false });
    let exportOk = false;
    for (let i = 0; i < 30 && !exportOk; i++) {
      if (fs.existsSync(exportMdPath)) exportOk = true; else await sleep(250);
    }
    record(tag + ": export-md writes a .md file", exportOk);
    if (exportOk) {
      const mdText = fs.readFileSync(exportMdPath, "utf8");
      record(tag + ": exported .md contains the script title", mdText.indexOf(savedTitle) !== -1);
    }
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

function pdfSmokePng(width, height, pixel = () => 0x5a) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width * 3 }, (_, i) => pixel(i)))]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function pdfStringText(token) {
  if (token[0] === "<") {
    const hex = token.slice(1, -1);
    const units = [];
    for (let i = hex.toUpperCase().startsWith("FEFF") ? 4 : 0; i + 4 <= hex.length; i += 4) units.push(parseInt(hex.slice(i, i + 4), 16));
    return String.fromCharCode(...units);
  }
  return token.slice(1, -1).replace(/\\([()\\])/g, "$1");
}

function pdfFileFacts(file) {
  const bytes = fs.readFileSync(file);
  const text = bytes.toString("latin1");
  const boxes = [...text.matchAll(/\/MediaBox ?\[([^\]]*)\]/g)].map((m) => m[1].trim().split(/\s+/).map(Number));
  return {
    bytes,
    header: text.startsWith("%PDF-"),
    pages: boxes.length,
    landscape: boxes.filter((b) => b[2] > b[3]).length,
    outline: /\/Outlines \d+ 0 R/.test(text),
    titles: [...text.matchAll(/\/Title ?(\((?:[^)\\]|\\.)*\)|<[0-9A-Fa-f]+>)/g)].map((m) => pdfStringText(m[1])),
    images: (text.match(/\/Subtype ?\/Image/g) || []).length,
    dates: [...text.matchAll(/\/(?:CreationDate|ModDate) ?\((D:[^)]*)\)/g)].map((m) => m[1])
  };
}

async function caseDesktopPdfExport(target, fixturesDir) {
  const tag = target.name + " desktop PDF export";
  const title = "Print — 中文 العربية 🎬 Bakery";
  const doc = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, "..", "src", "starters", "interview.json"), "utf8"));
  doc.title = title;
  doc.rows[0].visualImage = "data:image/png;base64," + pdfSmokePng(48, 30).toString("base64");
  const fixturePath = path.join(fixturesDir, "case-pdf.splitpage");
  fs.writeFileSync(fixturePath, JSON.stringify(doc), "utf8");
  const out = (name) => path.join(fixturesDir, "case-pdf-" + name + ".pdf");
  const products = [
    ["export-pdf", out("script")], ["export-packing-gear", out("gear")], ["export-packing-prop", out("prop")],
    ["export-broll-pdf", out("shots")], ["export-pdf", out("script-again")]
  ];
  const now = new Date();
  const day = "D:" + now.getFullYear() + String(now.getMonth() + 1).padStart(2, "0") + String(now.getDate()).padStart(2, "0") + "000000";

  let app = null;
  try {
    app = await launchApp(target, { label: "pdf-export", fixtures: [fixturePath], dialogs: products.map(([, file]) => file) });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    const opened = await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(title), 20000).catch(() => false);
    record(tag + ": the fixture with gear, props, b-roll and a picture is open", !!opened);

    for (const [action, file] of products) {
      await evalPage(cdp, "window.__desktopTest.runMenuCommand(" + JSON.stringify(action) + ")", { awaitPromise: false });
      let size = -1;
      for (let i = 0; i < 80; i++) {
        const seen = fs.existsSync(file) ? fs.statSync(file).size : -1;
        if (seen > 0 && seen === size) break;
        size = seen;
        await sleep(250);
      }
      record(tag + ": " + action + " writes " + path.basename(file), size > 0, "bytes=" + size);
    }

    const list = (await fetchJson(`http://127.0.0.1:${app.port}/json`)).body || [];
    const printViews = list.filter((t) => (t.url || "").startsWith("splitpage://print/"));
    record(tag + ": no print view is left open after the exports", printViews.length === 0, printViews.map((t) => t.url).join(", "));
    const problems = await evalPage(cdp, "Array.from(document.querySelectorAll('.toast.error, .toast.warn'), function (t) { return t.textContent; })");
    record(tag + ": the exports show no error or warning", Array.isArray(problems) && problems.length === 0, JSON.stringify(problems));

    if (!products.every(([, file]) => fs.existsSync(file))) return;
    const script = pdfFileFacts(out("script"));
    const gear = pdfFileFacts(out("gear"));
    const prop = pdfFileFacts(out("prop"));
    const shots = pdfFileFacts(out("shots"));
    const again = pdfFileFacts(out("script-again"));
    const all = [script, gear, prop, shots];
    record(tag + ": every file is a PDF with bookmarks", all.every((f) => f.header && f.outline),
      all.map((f) => f.header + "/" + f.outline).join(" "));
    record(tag + ": the script's bookmarks name its title, in Unicode, and its parts",
      script.titles.includes(title) && script.titles.includes("Production breakdown") && script.titles.includes("B-roll shot list"),
      JSON.stringify(script.titles.slice(0, 8)));
    record(tag + ": the script has portrait script pages and a landscape shot-list appendix",
      script.pages >= 2 && script.landscape >= 1 && script.landscape < script.pages, "pages=" + script.pages + " landscape=" + script.landscape);
    record(tag + ": the script's picture is in the PDF", script.images >= 1, "images=" + script.images);
    record(tag + ": the packing lists are portrait and bookmark their category",
      gear.landscape === 0 && prop.landscape === 0 && gear.titles.some((t) => /Gear/.test(t)) && prop.titles.some((t) => /Prop/.test(t)),
      JSON.stringify([gear.titles, prop.titles]));
    record(tag + ": the shot list is all landscape", shots.pages >= 1 && shots.landscape === shots.pages, "pages=" + shots.pages + " landscape=" + shots.landscape);
    record(tag + ": every PDF date is the captured day at midnight",
      all.every((f) => f.dates.length === 2 && f.dates.every((d) => d.startsWith(day))), JSON.stringify(all.map((f) => f.dates)));
    record(tag + ": the same document exported twice the same day is the same bytes", again.bytes.equals(script.bytes),
      "first=" + script.bytes.length + " again=" + again.bytes.length);
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseDesktopPdfUnavailablePicture(target, fixturesDir) {
  const tag = target.name + " desktop PDF export with a picture that cannot load";
  const title = "Print with a broken picture";
  const doc = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, "..", "src", "starters", "interview.json"), "utf8"));
  doc.title = title;
  const good = pdfSmokePng(48, 30);
  const broken = Buffer.concat([good.subarray(0, 33), Buffer.alloc(40, 0xab)]);
  doc.rows[0].visualImage = "data:image/png;base64," + good.toString("base64");
  doc.rows[1].visualImage = "data:image/png;base64," + broken.toString("base64");
  const fixturePath = path.join(fixturesDir, "case-pdf-broken.splitpage");
  fs.writeFileSync(fixturePath, JSON.stringify(doc), "utf8");
  const file = path.join(fixturesDir, "case-pdf-broken.pdf");

  let app = null;
  try {
    app = await launchApp(target, { label: "pdf-broken-picture", fixtures: [fixturePath], dialogs: [file] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    const opened = await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(title), 20000).catch(() => false);
    record(tag + ": the fixture with one good and one header-only broken picture is open", !!opened);
    await evalPage(cdp, "window.__desktopTest.runMenuCommand(\"export-pdf\")", { awaitPromise: false });
    let size = -1;
    for (let i = 0; i < 80; i++) {
      const seen = fs.existsSync(file) ? fs.statSync(file).size : -1;
      if (seen > 0 && seen === size) break;
      size = seen;
      await sleep(250);
    }
    record(tag + ": the PDF is still written", size > 0, "bytes=" + size);
    const toasts = await evalPage(cdp, "Array.from(document.querySelectorAll('.toast'), function (t) { return [t.className, t.textContent]; })");
    record(tag + ": one warning names the unavailable picture and no error is shown",
      Array.isArray(toasts) && toasts.filter(([kind, text]) => /\bwarn\b/.test(kind) && text.startsWith("1 picture could not be loaded")).length === 1 &&
      !toasts.some(([kind]) => /\berror\b/.test(kind)), JSON.stringify(toasts));
    if (size > 0) {
      const facts = pdfFileFacts(file);
      record(tag + ": the good picture is printed and the broken one is not", facts.header && facts.images === 1, "images=" + facts.images);
    }
    const list = (await fetchJson(`http://127.0.0.1:${app.port}/json`)).body || [];
    record(tag + ": no print view is left open", !list.some((t) => (t.url || "").startsWith("splitpage://print/")));
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseDesktopPdfDamagedPictures(target, fixturesDir) {
  const tag = target.name + " desktop PDF export with damaged pictures";
  const good = pdfSmokePng(90, 60, (i) => (i * i * 7 + i * 31) % 251);
  const garbled = Buffer.from(good);
  garbled.fill(0xab, good.length >> 1, (good.length >> 1) + 60);
  const pngs = [good.subarray(0, good.length >> 1), garbled, good.subarray(0, good.length - 12), Buffer.concat([good, Buffer.alloc(40, 7)])];
  const damaged = 3, printed = 4;
  const title = "Print with damaged pictures";
  const doc = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, "..", "src", "starters", "interview.json"), "utf8"));
  doc.title = title;
  doc.rows = Array.from({ length: damaged + printed }, (_, i) => ({ ...doc.rows[0], id: "damaged" + i,
    ...(pngs[i] && { visualImage: "data:image/png;base64," + pngs[i].toString("base64") }) }));
  doc.comments = [];
  const fixturePath = path.join(fixturesDir, "case-pdf-damaged.splitpage");
  fs.writeFileSync(fixturePath, JSON.stringify(doc), "utf8");
  const file = path.join(fixturesDir, "case-pdf-damaged.pdf");

  let app = null;
  try {
    app = await launchApp(target, { label: "pdf-damaged-pictures", fixtures: [fixturePath], dialogs: [file] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    const opened = await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(title), 20000).catch(() => false);
    record(tag + ": the fixture with damaged and irregular PNGs is open", !!opened);
    await evalPage(cdp, "(function () { var c = document.createElement('canvas'); c.width = 160; c.height = 120; var g = c.getContext('2d');" +
      " for (var i = 0; i < 300; i++) { g.fillStyle = 'hsl(' + i * 37 % 360 + ' 70% 50%)'; g.fillRect(i * 53 % 160, i * 91 % 120, 9, 7); }" +
      " var jpeg = atob(c.toDataURL('image/jpeg', 0.85).split(',')[1]);" +
      " var files = [jpeg.slice(0, jpeg.length / 2 | 0), jpeg.slice(0, -2), jpeg + 'trailing'];" +
      " window.__splitpageFormats.fixture(function (doc) { files.forEach(function (file, i) { doc.rows[" + pngs.length + " + i].visualImage = 'data:image/jpeg;base64,' + btoa(file); }); }); })()");
    await evalPage(cdp, "window.__desktopTest.runMenuCommand(\"export-pdf\")", { awaitPromise: false });
    let size = -1;
    for (let i = 0; i < 80; i++) {
      const seen = fs.existsSync(file) ? fs.statSync(file).size : -1;
      if (seen > 0 && seen === size) break;
      size = seen;
      await sleep(250);
    }
    record(tag + ": the PDF is written", size > 0, "bytes=" + size);
    const toasts = await evalPage(cdp, "Array.from(document.querySelectorAll('.toast'), function (t) { return [t.className, t.textContent]; })");
    record(tag + ": one warning counts the damaged pictures and no error is shown",
      Array.isArray(toasts) && toasts.filter(([kind, text]) => /\bwarn\b/.test(kind) && text.startsWith(damaged + " pictures could not be loaded")).length === 1 &&
      !toasts.some(([kind]) => /\berror\b/.test(kind)), JSON.stringify(toasts));
    if (size > 0) {
      const facts = pdfFileFacts(file);
      record(tag + ": every irregular picture is printed and no damaged one is", facts.header && facts.images === printed, "images=" + facts.images);
    }
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseWindowReveal(target, fixturesDir) {
  const tag = target.name + " window reveal";
  const fixture = writeFixture(fixturesDir, "reveal.splitpage", "Reveal Doc", [["a", "b"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const launches = [["a new blank script", [], "Untitled Script"], ["a handed file", [fixture], "Reveal Doc"], ["a restored script", [], "Reveal Doc"]];
  try {
    for (const [name, fixtures, title] of launches) {
      let app = null;
      try {
        app = await launchApp(target, { label: "reveal", userDataDir, fixtures });
        await waitForRows(app.cdp, 20000);
        await poll(app.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(title), 20000);
        await poll(app.cdp, "window.splitpageDesktop.__testShell('windowReveals', null).then(shown => shown.length > 0)", 10000);
        const shown = await shell(app.cdp, "windowReveals");
        record(tag + ": " + name + " is in the page before the window would show", shown.length === 1 && shown[0].reason === "content", JSON.stringify(shown));
      } finally {
        if (app) await teardown(app, tag + " (" + name + ")");
      }
    }
  } finally {
    rmrf(userDataDir);
  }
}

async function caseSecondInstance(target, fixturesDir) {
  const tag = target.name + " second instance";
  const fixtureA = writeFixture(fixturesDir, "case7-a.splitpage", "First Instance Doc", [["a", "b"]]);
  const fixtureB = writeFixture(fixturesDir, "case7-b.splitpage", "Second Instance Doc — 🚀", [["c", "d"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));

  let first = null;
  let second = null;
  let secondTabCdp = null;
  try {
    first = await launchApp(target, { label: "first-instance", userDataDir, fixtures: [fixtureA] });
    await waitForRows(first.cdp, 20000);
    await poll(first.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("First Instance Doc"), 15000);
    const firstTabId = await tabIdOfTarget(first.cdp);

    second = await launchApp(target, { label: "second-instance", userDataDir, fixtures: [fixtureB], skipCdp: true });
    const secondExited = await waitForExit(second.proc, 15000);
    record(tag + ": second launch exits quickly (single-instance lock)", secondExited === true);

    const newTabTarget = await pollNode(async () => {
      const { tabTargets } = await findTargetsByKind(first.port);
      const extra = tabTargets.filter((t) => t.tabId && t.tabId !== firstTabId);
      return extra.length ? extra[0] : null;
    }, 20000);
    record(tag + ": the second file opens in a NEW tab, not the first (it is no longer pristine)", !!newTabTarget);

    if (newTabTarget) {
      secondTabCdp = await connectTarget(newTabTarget);
      const gotSecondDoc = await poll(secondTabCdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Second Instance Doc — 🚀"), 15000);
      record(tag + ": the new tab shows the second file's title", !!gotSecondDoc);
    } else {
      record(tag + ": the new tab shows the second file's title", false, "no new tab target appeared");
    }

    const firstStillA = await evalPage(first.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("First Instance Doc"));
    record(tag + ": the first tab's document is untouched", firstStillA === true, String(firstStillA));
  } finally {
    if (secondTabCdp) { try { secondTabCdp.close(); } catch {} }
    if (second) {
      if (second.proc.exitCode === null) killPid(second.proc.pid);
      try { second.cdp.close(); } catch {}
    }
    if (first) {
      await teardown(first, tag);
    }
    rmrf(userDataDir);
  }
}

async function caseSessionRestore(target, fixturesDir) {
  const tag = target.name + " session restore";
  const fixtureC = writeFixture(fixturesDir, "case8-resume.splitpage", "Resume Me — 🎬", [["x", "y"], ["p", "q"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));

  let appA = null, appB = null;
  try {
    appA = await launchApp(target, { label: "open+save+quit", userDataDir, fixtures: [fixtureC] });
    await waitForRows(appA.cdp, 20000);
    await poll(appA.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Resume Me — 🎬"), 15000);
    await evalPage(appA.cdp, "window.__splitpageFormats.save()");
    await sleep(500);
    await teardown(appA, tag + " (first launch: open+save)");
    appA = null;

    appB = await launchApp(target, { label: "resume", userDataDir });
    await waitForRows(appB.cdp, 20000);
    const resumedTitle = await poll(appB.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Resume Me — 🎬"), 20000);
    record(tag + ": relaunch with no args resumes the last file", !!resumedTitle);
    const resumedRows = await evalPage(appB.cdp, "window.__splitpageFormats.state().rows.length");
    record(tag + ": resumed document's row count matches", resumedRows === 2, "rows=" + resumedRows);
  } finally {
    if (appA) await teardown(appA, tag + " (first launch: open+save)");
    if (appB) {
      await teardown(appB, tag + " (second launch: resume)");
    }
    rmrf(userDataDir);
  }
}

async function startTinyUpdateServer() {
  let base = "";
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      tag_name: "v99.0.0",
      html_url: base + "/r",
      assets: [{ name: "notes.txt", size: 1, browser_download_url: base + "/notes.txt" }]
    }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}`;
  return { server, url: base + "/repos/x/releases/latest", releaseUrl: base + "/r" };
}

async function startTinyReleaseServer(opts) {
  const noSums = !!(opts && opts.noSums);
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const ext = process.platform === "win32" ? "exe" : (process.platform === "darwin" ? "dmg" : "AppImage");
  const assetName = `SplitpageDesktopSetup-99.0.0-${arch}.${ext}`;
  const payload = Buffer.alloc(4096, 0x5a);
  const digest = crypto.createHash("sha256").update(payload).digest("hex");

  let base = "";
  const downloads = [];
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/asset")) {
      downloads.push(req.url);
      res.writeHead(302, { location: ((opts && opts.payloadBase) || base) + "/payload" });
      res.end();
      return;
    }
    if (req.url.startsWith("/payload")) {
      downloads.push(req.url);
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(payload.length) });
      res.end(payload);
      return;
    }
    if (req.url.startsWith("/sums")) {
      downloads.push(req.url);
      res.writeHead(200, { "content-type": "text/plain" });
      res.end(`${digest}  ${assetName}\n`);
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    const release = {
      tag_name: "v99.0.0",
      html_url: base + "/r",
      assets: noSums
        ? [{ name: assetName, size: payload.length, digest: "sha256:" + digest, browser_download_url: base + "/asset" }]
        : [
          { name: assetName, size: payload.length, digest: "sha256:" + digest, browser_download_url: base + "/asset" },
          { name: "SHA256SUMS", size: 64, browser_download_url: base + "/sums" }
        ]
    };
    if (opts && opts.mutate) opts.mutate(release);
    res.end(JSON.stringify(release));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}`;
  return { server, url: `${base}/repos/x/releases/latest`, assetName, size: payload.length, downloads };
}

async function caseUpdateStatus(target) {
  const tag = target.name + " update status";
  const mini = await startTinyUpdateServer();
  let app = null;
  try {
    app = await launchApp(target, { label: "update-check", allowUpdateCheck: true, updateApi: mini.url });
    await waitForRows(app.cdp, 20000);

    const status = await poll(app.cdp, "fetch('update-status.json',{cache:'no-store'}).then(function(r){return r.json();}).then(function(s){return s.updateAvailable ? s : null;})", 20000);
    record(tag + ": update-status.json reports updateAvailable:true", !!status && status.updateAvailable === true, JSON.stringify(status));
    record(tag + ": update-status.json reports the release URL", !!status && status.releaseUrl === mini.releaseUrl, JSON.stringify(status));

    const barWithoutReload = await poll(app.cdp,
      "(function(){ var b = document.getElementById('update-bar'); return b && b.hidden === false; })()", 15000);
    record(tag + ": the notice appears without a reload, from main's push", !!barWithoutReload);

    await app.cdp.send("Page.reload", {}).catch(() => {});
    await waitForRows(app.cdp, 20000);
    const barVisible = await poll(app.cdp, "(function(){ var b = document.getElementById('update-bar'); return b && b.hidden === false; })()", 15000);
    record(tag + ": the update notice bar appears", !!barVisible);
    const barText = await evalPage(app.cdp, "(document.getElementById('update-bar-text')||{}).textContent || ''");
    record(tag + ": the update notice mentions the new version", typeof barText === "string" && barText.indexOf("99.0.0") !== -1, barText);
    await evalPage(app.cdp, "document.getElementById('btn-file').click(); document.querySelector('#file-menu [data-file-action=about]').click()");
    const about = await poll(app.cdp, "(function(){ var modal = document.getElementById('about-modal'); return modal && !modal.hidden && document.getElementById('about-body').textContent; })()", 5000);
    record(tag + ": About shows the available desktop version", typeof about === "string" && about.includes("99.0.0"), about);
    await evalPage(app.cdp, "document.querySelector('#about-modal [data-about-close]').click()");
    record(tag + ": About closes", await evalPage(app.cdp, "document.getElementById('about-modal').hidden"));
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
    await new Promise((resolve) => mini.server.close(resolve));
  }
}

async function caseUpdateDownload(target) {
  const tag = target.name + " update download";
  const mini = await startTinyReleaseServer();
  let app = null;
  try {
    app = await launchApp(target, { label: "update-download", allowUpdateCheck: true, updateApi: mini.url });
    await waitForRows(app.cdp, 20000);

    const status = await poll(app.cdp,
      "window.splitpageDesktop.getUpdateStatus().then(function(s){ return s.checking ? null : s; })", 20000);
    record(tag + ": the launch check finds the release", !!status && status.updateAvailable === true, JSON.stringify(status));
    record(tag + ": ...and recognises an installer for this machine",
      !!status && status.canInstall === true, JSON.stringify(status));

    const label = await poll(app.cdp,
      "(function(){ var b = document.getElementById('update-bar-action'); return b && !b.hidden ? b.textContent : null; })()", 15000);
    record(tag + ": the notice offers Download", label === "Download", String(label));

    const result = await evalPage(app.cdp, "window.splitpageDesktop.downloadUpdate()");
    record(tag + ": the download succeeds", !!result && result.ok === true, JSON.stringify(result));
    record(tag + ": the download follows the release server's asset redirect", mini.downloads.includes("/payload"), JSON.stringify(mini.downloads));

    const after = await evalPage(app.cdp, "window.splitpageDesktop.getUpdateStatus()");
    const dl = (after && after.download) || {};
    record(tag + ": ...and reports it ready", dl.state === "ready", JSON.stringify(dl));
    record(tag + ": ...having received the whole file", dl.received === mini.size, JSON.stringify(dl));
    record(tag + ": ...verified against the published checksum", dl.verified === true, JSON.stringify(dl));

    const updatesDir = path.join(app.userDataDir, "updates");
    const onDisk = fs.existsSync(path.join(updatesDir, mini.assetName));
    record(tag + ": the installer is in userData/updates", onDisk, updatesDir);
    record(tag + ": the page is never told the path",
      !JSON.stringify(after).includes(app.userDataDir), JSON.stringify(after.download));

    const label2 = await poll(app.cdp,
      "(function(){ var b = document.getElementById('update-bar-action'); return b && !b.hidden ? b.textContent : null; })()", 15000);
    record(tag + ": the notice offers Install and restart", label2 === "Install and restart", String(label2));
    const install = await evalPage(app.cdp, "window.splitpageDesktop.installUpdate()");
    record(tag + ": installing is refused in test mode, not performed",
      !!install && install.ok === true && install.testMode === true, JSON.stringify(install));
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
    await new Promise((resolve) => mini.server.close(resolve));
  }
}

async function caseUpdateInvalidFeed(target) {
  for (const [name, mutate] of [
    ["unsafe release page", (release) => { release.html_url = "javascript:alert(1)"; }],
    ["array checksum URL", (release) => { release.assets[1].browser_download_url = [release.assets[1].browser_download_url]; }],
    ["another repository", (release) => { release.assets[0].browser_download_url = "https://github.com/another/repo/releases/download/tag/setup.exe"; }]
  ]) {
    const tag = target.name + " update invalid feed: " + name;
    const mini = await startTinyReleaseServer({ mutate });
    let app = null;
    try {
      app = await launchApp(target, { label: "update-invalid", allowUpdateCheck: true, updateApi: mini.url });
      await waitForRows(app.cdp, 20000);
      const status = await poll(app.cdp,
        "window.splitpageDesktop.getUpdateStatus().then(function(s){ return s.checking ? null : s; })", 20000);
      record(tag + ": the check fails closed", !!status && !!status.error && !status.updateAvailable && !status.canInstall, JSON.stringify(status));
      record(tag + ": no release link is exposed", !!status && status.releaseUrl === null, JSON.stringify(status));
      const result = await evalPage(app.cdp, "window.splitpageDesktop.downloadUpdate()");
      record(tag + ": no download can start", !!result && result.ok === false, JSON.stringify(result));
      record(tag + ": no asset or checksum was requested", mini.downloads.length === 0, JSON.stringify(mini.downloads));
      record(tag + ": the update notice stays hidden", await evalPage(app.cdp, "document.getElementById('update-bar').hidden"));
    } finally {
      if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
      await new Promise((resolve) => mini.server.close(resolve));
    }
  }
}

async function caseUpdateRedirectOffOrigin(target) {
  const tag = target.name + " update redirected off the release host";
  const elsewhere = [];
  const other = http.createServer((req, res) => {
    elsewhere.push(req.url);
    res.writeHead(200, { "content-type": "application/octet-stream" });
    res.end(Buffer.alloc(4096, 0x5a));
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  const mini = await startTinyReleaseServer({ payloadBase: `http://127.0.0.1:${other.address().port}` });
  let app = null;
  try {
    app = await launchApp(target, { label: "update-redirect", allowUpdateCheck: true, updateApi: mini.url });
    await waitForRows(app.cdp, 20000);
    const status = await poll(app.cdp,
      "window.splitpageDesktop.getUpdateStatus().then(function(s){ return s.checking ? null : s; })", 20000);
    record(tag + ": the launch check still finds the release", !!status && status.canInstall === true, JSON.stringify(status));
    const result = await evalPage(app.cdp, "window.splitpageDesktop.downloadUpdate()");
    record(tag + ": the download fails", !!result && result.ok === false && result.error === "download-failed", JSON.stringify(result));
    record(tag + ": the release host's redirect was requested", mini.downloads.includes("/asset"), JSON.stringify(mini.downloads));
    record(tag + ": the other host is never requested", elsewhere.length === 0, JSON.stringify(elsewhere));
    record(tag + ": no installer is left on disk", !fs.existsSync(path.join(app.userDataDir, "updates", mini.assetName)));
    const install = await evalPage(app.cdp, "window.splitpageDesktop.installUpdate()");
    record(tag + ": installing it is refused", !!install && install.ok === false && install.error === "not-downloaded", JSON.stringify(install));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    await new Promise((resolve) => mini.server.close(resolve));
    await new Promise((resolve) => other.close(resolve));
  }
}

async function caseUpdateNoChecksum(target) {
  const tag = target.name + " update without a checksum";
  const mini = await startTinyReleaseServer({ noSums: true });
  let app = null;
  try {
    app = await launchApp(target, { label: "update-no-sums", allowUpdateCheck: true, updateApi: mini.url });
    await waitForRows(app.cdp, 20000);

    const status = await poll(app.cdp,
      "window.splitpageDesktop.getUpdateStatus().then(function(s){ return s.checking ? null : s; })", 20000);
    record(tag + ": the launch check still finds the release", !!status && status.updateAvailable === true, JSON.stringify(status));

    const result = await evalPage(app.cdp, "window.splitpageDesktop.downloadUpdate()");
    record(tag + ": the download is refused", !!result && result.ok === false, JSON.stringify(result));
    record(tag + ": ...saying it has no published checksum",
      !!result && String(result.message || "").indexOf("checksum") !== -1, JSON.stringify(result));

    const after = await evalPage(app.cdp, "window.splitpageDesktop.getUpdateStatus()");
    const dl = (after && after.download) || {};
    record(tag + ": ...and the state is failed, never ready", dl.state === "failed", JSON.stringify(dl));

    const stillThere = fs.existsSync(path.join(app.userDataDir, "updates", mini.assetName));
    record(tag + ": ...and the file it fetched is not left on disk", !stillThere);

    const install = await evalPage(app.cdp, "window.splitpageDesktop.installUpdate()");
    record(tag + ": installing it is refused outright",
      !!install && install.ok === false && install.error === "not-downloaded", JSON.stringify(install));
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
    await new Promise((resolve) => mini.server.close(resolve));
  }
}

async function caseCleanClose(target) {
  const tag = target.name + " clean close (regression)";
  let app = null;
  try {
    app = await launchApp(target, { label: "clean-close" });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);

    const t0 = Date.now();
    await fireEval(cdp, "window.close()", { awaitPromise: false, userGesture: true });
    const exited = await waitForExit(app.proc, 45000);
    const elapsedMs = Date.now() - t0;
    record(tag + ": process exits within 45s of window.close()", exited === true, "elapsed=" + elapsedMs + "ms");
    record(tag + ": exit code is 0", app.proc.exitCode === 0, "exitCode=" + app.proc.exitCode + " signal=" + app.proc.signalCode);

    const stderrText = app.getStderr() || "";
    const hasTestMarker = stderrText.indexOf("[splitpage-test]") !== -1;
    const hasDestroyedError = stderrText.indexOf("Object has been destroyed") !== -1;
    record(tag + ": stderr has no \"[splitpage-test]\" line", !hasTestMarker, hasTestMarker ? stderrText.slice(-2000) : "");
    record(tag + ": stderr has no \"Object has been destroyed\"", !hasDestroyedError, hasDestroyedError ? stderrText.slice(-2000) : "");
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseUnsavedChangesClose(target) {
  const tag = target.name + " unsaved-changes close";

  let app = null;
  try {
    app = await launchApp(target, { label: "unsaved-close-cancel-then-confirm", dialogs: ["cancel", "confirm"] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);

    await evalPage(cdp,
      "(function(){ var b = document.querySelector('.add-row-btn'); if (b) b.click(); return !!b; })()",
      { userGesture: true });
    const dirtyShown = await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
    record(tag + ": editing marks the document dirty in the shared Save control", !!dirtyShown);

    const seenBeforeClose = await dialogsSeen(cdp);
    await fireEval(cdp, "window.close()", { awaitPromise: false, userGesture: true });
    await waitForDialogAnswered(cdp, seenBeforeClose);
    const stillAliveAfterCancel = app.proc.exitCode === null;
    let pageStillThere = false;
    if (stillAliveAfterCancel) {
      const list = (await fetchJson(`http://127.0.0.1:${app.port}/json`, undefined, 4000).catch(() => ({ body: [] }))).body || [];
      pageStillThere = Array.isArray(list) && list.some((t) => t.type === "page");
    }
    record(tag + ": 'cancel' on the unsaved-changes prompt keeps the window open",
      stillAliveAfterCancel && pageStillThere,
      "exitCode=" + app.proc.exitCode + " pageStillThere=" + pageStillThere);

    const stillDirty = await evalPage(cdp,
      "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()"
    ).catch(() => null);
    record(tag + ": the same dirty document is still showing after 'cancel'", stillDirty === true, String(stillDirty));

    await fireEval(cdp, "window.close()", { awaitPromise: false, userGesture: true });
    const exited = await waitForExit(app.proc, 20000);
    record(tag + ": 'confirm' on the unsaved-changes prompt closes the window", exited === true);
    record(tag + ": process exits with code 0 after confirming", app.proc.exitCode === 0, "exitCode=" + app.proc.exitCode);
  } finally {
    if (app) {
      await teardown(app, tag + " (cancel-then-confirm)");
      rmrf(app.userDataDir);
    }
  }

  let app2 = null;
  try {
    app2 = await launchApp(target, { label: "unsaved-close-no-dialogs-default-stay" });
    const cdp2 = app2.cdp;
    await waitForRows(cdp2, 20000);

    await evalPage(cdp2,
      "(function(){ var b = document.querySelector('.add-row-btn'); if (b) b.click(); return !!b; })()",
      { userGesture: true });
    await poll(cdp2, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);

    const seenBeforeClose2 = await dialogsSeen(cdp2);
    await fireEval(cdp2, "window.close()", { awaitPromise: false, userGesture: true });
    await waitForDialogAnswered(cdp2, seenBeforeClose2);
    const stillAlive2 = app2.proc.exitCode === null;
    record(tag + ": dirty close with NO pre-answered dialog stays open (test-mode default = Stay)",
      stillAlive2, "exitCode=" + app2.proc.exitCode);

    const checkName = tag + ": no visible top-level window appeared during the whole case (MainWindowHandle=0)";
    if (IS_WINDOWS) {
      const handle = getMainWindowHandle(app2.proc.pid);
      record(checkName, handle === 0, "handle=" + handle);
    } else {
      skip(checkName, WINDOWS_ONLY + " — MainWindowHandle has no X11 equivalent, and under Xvfb there is no real screen to have appeared on");
    }
  } finally {
    if (app2) {
      await teardown(app2, tag + " (no pre-answered dialog)", { expectForceKill: ENDS_DIRTY });
      rmrf(app2.userDataDir);
    }
  }
}

async function caseCloseAuthorityNoGesture(target) {
  const tag = target.name + " close authority (no user gesture anywhere)";
  let app = null;
  try {
    app = await launchApp(target, { label: "close-authority-no-gesture", dialogs: ["cancel", "confirm"] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);

    await evalPage(cdp, "window.__desktopTest.markDirtyForTest(); true", { awaitPromise: false });
    const dirtyShown = await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
    record(tag + ": markDirtyForTest() dirties the document with zero DOM interaction", !!dirtyShown);

    await evalPage(cdp, "window.splitpageDesktop.getSessionInfo()");

    const seenBeforeClose = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    await waitForDialogAnswered(cdp, seenBeforeClose);
    const stillAliveAfterCancel = app.proc.exitCode === null;
    let pageStillThere = false;
    if (stillAliveAfterCancel) {
      const list = (await fetchJson(`http://127.0.0.1:${app.port}/json`, undefined, 4000).catch(() => ({ body: [] }))).body || [];
      pageStillThere = Array.isArray(list) && list.some((t) => t.type === "page");
    }
    record(tag + ": close is still prompted with no user gesture, and 'cancel' keeps the window open",
      stillAliveAfterCancel && pageStillThere,
      "exitCode=" + app.proc.exitCode + " pageStillThere=" + pageStillThere);

    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 20000);
    record(tag + ": 'confirm' closes the window for real, still with no user gesture", exited === true);
    record(tag + ": process exits with code 0", app.proc.exitCode === 0, "exitCode=" + app.proc.exitCode);
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseCloseFromPageIsUnguarded(target) {
  const tag = target.name + " page-initiated window.close() (documented, not user-reachable)";
  let app = null;
  try {
    app = await launchApp(target, { label: "close-from-page-unguarded" });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await evalPage(cdp, "window.__desktopTest.markDirtyForTest(); true", { awaitPromise: false });
    await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
    await evalPage(cdp, "window.splitpageDesktop.getSessionInfo()");

    await fireEval(cdp, "window.close()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 20000);
    record(tag + ": closes immediately with no dialog and no chance to cancel, even though the document is dirty",
      exited === true && app.proc.exitCode === 0,
      "exited=" + exited + " exitCode=" + app.proc.exitCode);
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseQuitAuthorityNoGesture(target) {
  const tag = target.name + " quit authority (no user gesture anywhere)";
  let app = null;
  try {
    app = await launchApp(target, { label: "quit-authority-no-gesture", dialogs: ["cancel", "confirm"] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await evalPage(cdp, "window.__desktopTest.markDirtyForTest(); true", { awaitPromise: false });
    await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
    await evalPage(cdp, "window.splitpageDesktop.getSessionInfo()");

    const seenBeforeQuit = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    await waitForDialogAnswered(cdp, seenBeforeQuit);
    record(tag + ": quitting still prompts with no user gesture, and 'cancel' keeps the app alive",
      app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);

    await fireEval(cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 20000);
    record(tag + ": 'confirm' quits for real, still with no user gesture", exited === true);
    record(tag + ": process exits with code 0", app.proc.exitCode === 0, "exitCode=" + app.proc.exitCode);
  } finally {
    if (app) {
      await teardown(app, tag);
      rmrf(app.userDataDir);
    }
  }
}

async function caseSecondInstanceRelativePath(target, fixturesDir) {
  const tag = target.name + " second instance (relative path from a different cwd)";
  const fixtureName = "case7c-relative.splitpage";
  const fixtureTitle = "Relative Path Doc — 🎯";
  writeFixture(fixturesDir, fixtureName, fixtureTitle, [["m", "n"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));

  let first = null;
  let secondProc = null;
  try {
    first = await launchApp(target, { label: "first-instance-relpath", userDataDir });
    await waitForRows(first.cdp, 20000);

    const port = await freePort();
    const env = { ...process.env, SPLITPAGE_USER_DATA: userDataDir, SPLITPAGE_TEST: "1", SPLITPAGE_NO_UPDATE_CHECK: "1" };
    const flags = [...platformFlagsFor(target), `--remote-debugging-port=${port}`];
    const args = target.kind === "dev" ? [target.appPath, ...flags, fixtureName] : [...flags, fixtureName];
    secondProc = spawn(target.exe, args, { cwd: fixturesDir, env, stdio: ["ignore", "pipe", "pipe"] });
    const secondExited = await waitForExit(secondProc, 15000);
    record(tag + ": second launch exits quickly (single-instance lock)", secondExited === true);

    const gotDoc = await poll(first.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify(fixtureTitle), 15000);
    record(tag + ": first window opens the relative-path file resolved against the SECOND process's cwd", !!gotDoc);
  } finally {
    if (secondProc && secondProc.exitCode === null) killPid(secondProc.pid);
    if (first) await teardown(first, tag);
    rmrf(userDataDir);
  }
}

async function caseTabstripOrigin(target) {
  const tag = target.name + " tabstrip origin: no file/draft/history bridge, no /api proxy";
  let app = null;
  let stripCdp = null;
  try {
    app = await launchApp(target, { label: "tabstrip-origin" });
    await waitForRows(app.cdp, 20000);

    const stripTarget = await pollNode(async () => {
      const { tabStripTargets } = await findTargetsByKind(app.port);
      return tabStripTargets.length ? tabStripTargets[0] : null;
    }, 20000).catch(() => null);
    record(tag + ": the tab strip's own CDP target appears", !!stripTarget);
    if (!stripTarget) return;

    stripCdp = await connectTarget(stripTarget);
    await poll(stripCdp, "typeof window.splitpageTabStrip !== 'undefined'", 15000).catch(() => {});

    const noDesktopBridge = await evalPage(stripCdp, "typeof window.splitpageDesktop === 'undefined'");
    record(tag + ": window.splitpageDesktop is undefined on the strip origin", noDesktopBridge === true, String(noDesktopBridge));

    const noReadFile = await evalPage(stripCdp, "typeof (window.splitpageTabStrip && window.splitpageTabStrip.readFile) === 'undefined'");
    record(tag + ": window.splitpageTabStrip.readFile is undefined", noReadFile === true, String(noReadFile));

    const apiAttempt = await evalPage(stripCdp,
      "new Promise(function(resolve){" +
      "  var out = { outcome: null, violated: null, blocked: null };" +
      "  document.addEventListener('securitypolicyviolation', function(e){" +
      "    out.violated = e.violatedDirective; out.blocked = e.blockedURI;" +
      "  }, { once: true });" +
      "  fetch('splitpage://tabstrip/api/health').then(" +
      "    function(r){ out.outcome = 'status:' + r.status; }," +
      "    function(){ out.outcome = 'refused'; });" +
      "  setTimeout(function(){ resolve(out); }, 2000);" +
      "})");
    record(tag + ": fetch('splitpage://tabstrip/api/health') never leaves the strip — refused by its own connect-src 'none' (#65)",
      !!apiAttempt && apiAttempt.outcome === "refused" && apiAttempt.violated === "connect-src",
      JSON.stringify(apiAttempt));
  } finally {
    if (stripCdp) { try { stripCdp.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseTabKeysMenuAndStrip(target, fixturesDir) {
  const tag = target.name + " tab strip: keys, tab menu, reopen, inactive, font";
  const fixtureA = writeFixture(fixturesDir, "case-tab-keys-a.splitpage", "Tab Keys A", [["1", "2"]]);
  const fixtureB = writeFixture(fixturesDir, "case-tab-keys-b.splitpage", "Tab Keys B", [["3", "4"]]);
  let app = null;
  let stripCdp = null;
  try {
    app = await launchApp(target, { label: "tab-keys", fixtures: [fixtureA, fixtureB] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    const windowNow = async () => (await shell(cdp, "listTargets", {})).windows[0];
    const opened = await pollNode(async () => {
      const w = await windowNow();
      return w.tabs.filter((t) => t.path).length === 2 ? w : null;
    }, 20000);
    const [first, second] = opened.tabs.map((t) => t.tabId);
    const shows = (tabId) => pollNode(async () => (await windowNow()).activeTabId === tabId, 10000).then(() => true, () => false);

    await shell(cdp, "clickAppMenuItem", { label: "Tab 1" });
    record(tag + ": the first tab's key shows the first tab", await shows(first));
    await shell(cdp, "clickAppMenuItem", { label: "Last Tab" });
    record(tag + ": the last tab's key shows the last tab", await shows(second));

    const mine = await tabIdOfTarget(cdp);
    const other = opened.tabs.find((t) => t.tabId !== mine);
    await shell(cdp, "closeTab", { tabId: other.tabId });
    await pollNode(async () => (await windowNow()).tabs.length === 1, 10000);
    await shell(cdp, "clickAppMenuItem", { label: "Reopen Closed Tab" });
    const reopened = await pollNode(async () => {
      const w = await windowNow();
      const tab = w.tabs.find((t) => t.path && path.basename(t.path) === path.basename(other.path));
      return tab && w.activeTabId === tab.tabId ? tab : null;
    }, 20000).catch(() => null);
    record(tag + ": Reopen Closed Tab opens the closed file again", !!reopened);

    const stripTarget = await pollNode(async () => (await findTargetsByKind(app.port)).tabStripTargets[0] || null, 20000);
    stripCdp = await connectTarget(stripTarget);
    await poll(stripCdp, "document.querySelectorAll('.tab').length === 2", 15000);

    const font = await evalPage(stripCdp,
      "document.fonts.load('13px Chivo').then(function(faces){return {faces:faces.length," +
      "family:getComputedStyle(document.querySelector('.tab')).fontFamily};})");
    record(tag + ": the strip draws in its own copy of Chivo", font.faces > 0 && /Chivo/.test(font.family), JSON.stringify(font));

    const dimmed = "(function(){var s=document.querySelector('.tabstrip');var c=s.firstElementChild;" +
      "return s.classList.contains('tabstrip--behind') && Number(getComputedStyle(c).opacity) < 1;})()";
    const full = "(function(){var s=document.querySelector('.tabstrip');var c=s.firstElementChild;" +
      "return !s.classList.contains('tabstrip--behind') && Number(getComputedStyle(c).opacity) === 1;})()";
    await shell(cdp, "windowActive", { active: false });
    record(tag + ": the strip dims behind another app", await poll(stripCdp, dimmed, 5000).then(() => true, () => false));
    await shell(cdp, "windowActive", { active: true });
    record(tag + ": the strip is back when the window is active", await poll(stripCdp, full, 5000).then(() => true, () => false));

    await evalPage(stripCdp,
      "document.querySelector('.tab').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})),true");
    const menu = await pollNode(async () => {
      const items = await shell(cdp, "contextMenu", {});
      return items.length ? items : null;
    }, 5000).catch(() => []);
    record(tag + ": right-click on a tab gives Close and Close others",
      menu.map((item) => item.label).join("|") === "Close|Close others", JSON.stringify(menu));
    await shell(cdp, "clickContextMenuItem", { label: "Close others" });
    const kept = await pollNode(async () => {
      const w = await windowNow();
      return w.tabs.length === 1 ? w.tabs[0].tabId : null;
    }, 10000).catch(() => null);
    record(tag + ": Close others keeps the clicked tab", kept === mine, String(kept));
  } finally {
    if (stripCdp) { try { stripCdp.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseEmptySpaceMenu(target, fixturesDir) {
  const tag = target.name + " right-click on empty space";
  const fixture = writeFixture(fixturesDir, "case-empty-menu.splitpage", "Empty Menu Doc", [["Shot", "Narration"]]);
  let app = null;
  try {
    app = await launchApp(target, { label: "empty-menu", fixtures: [fixture] });
    const cdp = app.cdp;
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === 'Empty Menu Doc'", 20000);
    await waitForRows(cdp, 20000);
    await evalPage(cdp, "window.__onboarding.autoShowDecided()");
    await evalPage(cdp, "(function(){var m=document.getElementById('onboarding-modal');if(!m.hidden)m.querySelector('[data-onboard-action=skip]').click();return true;})()");
    const cell = "document.querySelector('#rows .cell-editable[data-field=\"audioText\"]')";
    await typeOver(cdp, cell, "x");
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    await poll(cdp, cell + ".textContent.trim() === ''", 5000);
    const inCell = await evalPage(cdp,
      "(function(){var r=" + cell + ".getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()");
    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: inCell.x, y: inCell.y, button: "right", clickCount: 1 });
    }
    // why: Paste is also off while the clipboard is empty, as on a build machine, so only the unit test checks it is on
    const cellMenu = await pollNode(async () => {
      const items = await shell(cdp, "contextMenu", {});
      return items.length ? items : null;
    }, 10000).catch(() => []);
    record(tag + ": an emptied cell offers Paste, Find, Command menu and Select all",
      cellMenu.map((item) => item.label).join("|") === "Paste|Find…|Command menu…|separator|Select all", JSON.stringify(cellMenu));

    const point = await evalPage(cdp,
      "(function(){getSelection().removeAllRanges();var x=4;for(var y=innerHeight-20;y>100;y-=20){" +
      "var e=document.elementFromPoint(x,y);" +
      "if(e&&!e.closest('a,img,input,textarea,button,[contenteditable]'))return {x:x,y:y};}return null;})()");
    record(tag + ": the script has empty space to click", !!point, JSON.stringify(point));
    if (!point) return;

    for (const type of ["mousePressed", "mouseReleased"]) {
      await cdp.send("Input.dispatchMouseEvent", { type, x: point.x, y: point.y, button: "right", clickCount: 1 });
    }
    const menu = await pollNode(async () => {
      const items = await shell(cdp, "contextMenu", {});
      return items[0] && !items[0].enabled ? items : null;
    }, 10000).catch(() => shell(cdp, "contextMenu", {}));
    record(tag + ": the menu offers Paste, Find, Command menu and Select all",
      menu.map((item) => item.label).join("|") === "Paste|Find…|Command menu…|separator|Select all", JSON.stringify(menu));
    record(tag + ": Paste is off where no text can go", menu[0] && menu[0].enabled === false, JSON.stringify(menu[0]));
    await shell(cdp, "clickContextMenuItem", { label: "Command menu…" });
    record(tag + ": Command menu opens the command menu",
      await poll(cdp, "!document.getElementById('cmdk').hidden", 5000).then(() => true, () => false));
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await poll(cdp, "document.getElementById('cmdk').hidden", 5000);
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseCtrlTNewTab(target) {
  const tag = target.name + " Ctrl+T (__testShell createTab): a new pristine blank tab";
  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "ctrl-t-new-tab" });
    await waitForRows(app.cdp, 20000);

    const newTabId = await shell(app.cdp, "createTab", {});
    record(tag + ": createTab returns a well-formed tabId", typeof newTabId === "string" && /^[0-9a-f]{32}$/.test(newTabId), String(newTabId));
    if (typeof newTabId !== "string") return;

    cdp2 = await connectTab(app, newTabId);
    await pollNode(async () => (await tabIdOfTarget(cdp2)) === newTabId, 15000);
    const intentType = await evalPage(cdp2, "window.splitpageDesktop.launchIntent.type");
    record(tag + ": the new tab's DESKTOP.launchIntent.type is 'blank'", intentType === "blank", String(intentType));

    const listing = await shell(app.cdp, "listTargets", {});
    const w = listing.windows.find((x) => x.tabs.some((t) => t.tabId === newTabId));
    const t = w && w.tabs.find((tt) => tt.tabId === newTabId);
    record(tag + ": main records the new tab as pristine and not dirty",
      !!t && t.pristine === true && t.dirty === false, JSON.stringify(t));
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseEditMenuUndoRedo(target, fixturesDir) {
  const tag = target.name + " Edit menu: Undo and Redo";
  const fixture = writeFixture(fixturesDir, "case-edit-menu.splitpage", "Edit Menu Doc", [["Shot", "Narration"]]);
  const cell = "document.querySelector('#rows .cell-editable[data-field=\"audioText\"]')";
  const title = "document.getElementById('doc-title')";
  let app = null;
  try {
    app = await launchApp(target, { label: "edit-menu", fixtures: [fixture] });
    const cdp = app.cdp;
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === 'Edit Menu Doc'", 20000);
    await waitForRows(cdp, 20000);
    await evalPage(cdp, "window.__onboarding.autoShowDecided()");
    await evalPage(cdp, "(function(){var m=document.getElementById('onboarding-modal');if(!m.hidden)m.querySelector('[data-onboard-action=skip]').click();return true;})()");
    const shows = (expression) => poll(cdp, expression, 5000).catch(() => false);
    const cellIs = (text) => cell + ".textContent === " + JSON.stringify(text);
    const before = await evalPage(cdp, cell + ".textContent");
    const typed = before + "X";

    await evalPage(cdp, "(function(){var c=" + cell + ";c.focus();var s=getSelection();s.selectAllChildren(c);s.collapseToEnd();return true;})()");
    await cdp.send("Input.insertText", { text: "X" });
    record(tag + ": typing reaches the script cell", await shows(cellIs(typed)), await evalPage(cdp, cell + ".textContent"));
    await shell(cdp, "clickEditMenuItem", { label: "Undo" });
    record(tag + ": Undo takes back the script edit", await shows(cellIs(before)), await evalPage(cdp, cell + ".textContent"));
    await shell(cdp, "clickEditMenuItem", { label: "Redo" });
    record(tag + ": Redo puts the script edit back", await shows(cellIs(typed)), await evalPage(cdp, cell + ".textContent"));

    await evalPage(cdp, "(function(){var t=" + title + ";t.focus();t.setSelectionRange(t.value.length,t.value.length);return true;})()");
    await cdp.send("Input.insertText", { text: "Z" });
    record(tag + ": typing reaches the title box", await shows(title + ".value === 'Edit Menu DocZ'"));
    await shell(cdp, "clickEditMenuItem", { label: "Undo" });
    record(tag + ": in the title box, Undo is the box's own", await shows(title + ".value === 'Edit Menu Doc'"), await evalPage(cdp, title + ".value"));
    record(tag + ": the box's Undo leaves the script alone", await evalPage(cdp, cellIs(typed)));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
  }
}

async function caseTabRoutingRules(target, fixturesDir) {
  const tag = target.name + " routing: pristine reuse, dirty->new tab, path dedupe (same and cross window)";
  const fixtureA = writeFixture(fixturesDir, "case-route-a.splitpage", "Route A Doc", [["1", "2"]]);
  const fixtureB = writeFixture(fixturesDir, "case-route-b.splitpage", "Route B Doc — 🧭", [["3", "4"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));

  async function sendSecondInstance(fixturePath) {
    const port = await freePort();
    const flags = [...platformFlagsFor(target), `--remote-debugging-port=${port}`];
    const args = target.kind === "dev" ? [target.appPath, ...flags, fixturePath] : [...flags, fixturePath];
    const env = { ...process.env, SPLITPAGE_USER_DATA: userDataDir, SPLITPAGE_TEST: "1", SPLITPAGE_NO_UPDATE_CHECK: "1" };
    const proc = spawn(target.exe, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    await waitForExit(proc, 15000);
  }

  let app = null;
  let cdpB = null;
  try {
    app = await launchApp(target, { label: "routing-rules", userDataDir });
    await waitForRows(app.cdp, 20000);
    const tab1Id = await tabIdOfTarget(app.cdp);

    await sendSecondInstance(fixtureA);
    const reused = await poll(app.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Route A Doc"), 15000).catch(() => null);
    record(tag + ": routing into a pristine tab reuses it (count stays 1)", !!reused);
    let listing = await shell(app.cdp, "listTargets", {});
    let totalTabs = listing.windows.reduce((n, w) => n + w.tabs.length, 0);
    record(tag + ": tab count is still 1 after the pristine reuse", totalTabs === 1, "total=" + totalTabs);

    await dirtyTabForTest(app.cdp);
    await sendSecondInstance(fixtureB);
    const newTabTarget = await pollNode(async () => {
      const { tabTargets } = await findTargetsByKind(app.port);
      const extra = tabTargets.filter((t) => t.tabId && t.tabId !== tab1Id);
      return extra.length ? extra[0] : null;
    }, 20000).catch(() => null);
    record(tag + ": routing from a dirty tab opens a NEW tab (count becomes 2)", !!newTabTarget);
    const tab1TitleStill = await evalPage(app.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Route A Doc"));
    record(tag + ": the original (dirty) tab is untouched", tab1TitleStill === true, String(tab1TitleStill));
    if (!newTabTarget) return;

    cdpB = await connectTarget(newTabTarget);
    const tabBId = newTabTarget.tabId;
    const gotB = await poll(cdpB, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Route B Doc — 🧭"), 15000).catch(() => null);
    record(tag + ": the new tab shows the second file's document", !!gotB);

    await sendSecondInstance(fixtureB);
    listing = await shell(app.cdp, "listTargets", {});
    totalTabs = listing.windows.reduce((n, w) => n + w.tabs.length, 0);
    record(tag + ": opening the same path again does not duplicate the tab (still 2)", totalTabs === 2, "total=" + totalTabs);
    let ownerWindow = listing.windows.find((w) => w.tabs.some((t) => t.tabId === tabBId));
    record(tag + ": the existing tab for that path is activated, not duplicated", !!ownerWindow && ownerWindow.activeTabId === tabBId, JSON.stringify(ownerWindow));

    const newWindowId = await shell(app.cdp, "moveTabToWindow", { tabId: tabBId, windowId: null });
    record(tag + ": the tab moved into a new window", typeof newWindowId === "string");
    await sendSecondInstance(fixtureB);
    listing = await shell(app.cdp, "listTargets", {});
    totalTabs = listing.windows.reduce((n, w) => n + w.tabs.length, 0);
    record(tag + ": opening the same path from a second window still dedupes (still 2 tabs, 2 windows)",
      totalTabs === 2 && listing.windows.length === 2, JSON.stringify(listing.windows));
    ownerWindow = listing.windows.find((w) => w.tabs.some((t) => t.tabId === tabBId));
    record(tag + ": the tab in the second window is the one activated",
      !!ownerWindow && ownerWindow.windowId === newWindowId && ownerWindow.activeTabId === tabBId, JSON.stringify(ownerWindow));
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseCloseTabCleanAndDirty(target) {
  const tag = target.name + " close-tab (same path as middle-click): clean vs dirty, only that tab";
  let app = null;
  let cdpWitness = null, cdpDirty = null;
  try {
    app = await launchApp(target, { label: "close-tab-clean-dirty", dialogs: ["cancel", "confirm"] });
    await waitForRows(app.cdp, 20000);
    const tab1Id = await tabIdOfTarget(app.cdp);

    const witnessId = await shell(app.cdp, "createTab", {});
    cdpWitness = await connectTab(app, witnessId);
    await waitForRows(cdpWitness, 20000);

    const cleanId = await shell(app.cdp, "createTab", {});
    await shell(app.cdp, "closeTab", { tabId: cleanId });
    let listing = await shell(app.cdp, "listTargets", {});
    let allTabIds = listing.windows.flatMap((w) => w.tabs.map((t) => t.tabId));
    record(tag + ": closing a clean tab removes it immediately, no dialog needed", allTabIds.indexOf(cleanId) === -1, JSON.stringify(allTabIds));
    record(tag + ": the app is still running", app.proc.exitCode === null);

    const dirtyId = await shell(app.cdp, "createTab", {});
    cdpDirty = await connectTab(app, dirtyId);
    await waitForRows(cdpDirty, 20000);
    await dirtyTabForTest(cdpDirty);

    await shell(app.cdp, "closeTab", { tabId: dirtyId });
    listing = await shell(app.cdp, "listTargets", {});
    allTabIds = listing.windows.flatMap((w) => w.tabs.map((t) => t.tabId));
    record(tag + ": 'cancel' keeps the dirty tab open", allTabIds.indexOf(dirtyId) !== -1, JSON.stringify(allTabIds));

    await shell(app.cdp, "closeTab", { tabId: dirtyId });
    listing = await shell(app.cdp, "listTargets", {});
    allTabIds = listing.windows.flatMap((w) => w.tabs.map((t) => t.tabId));
    record(tag + ": 'confirm' closes the dirty tab for real", allTabIds.indexOf(dirtyId) === -1, JSON.stringify(allTabIds));

    record(tag + ": the driver and witness tabs were never touched",
      allTabIds.indexOf(tab1Id) !== -1 && allTabIds.indexOf(witnessId) !== -1, JSON.stringify(allTabIds));
  } finally {
    if (cdpWitness) { try { cdpWitness.close(); } catch {} }
    if (cdpDirty) { try { cdpDirty.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseLastTabClosesWindowLastWindowQuits(target) {
  const tag = target.name + " close-tab: last tab closes the window; last window quit exits 0";
  let app = null;
  try {
    app = await launchApp(target, { label: "last-tab-closes-window" });
    await waitForRows(app.cdp, 20000);
    const tab1Id = await tabIdOfTarget(app.cdp);

    const tab2Id = await shell(app.cdp, "createTab", {});
    await shell(app.cdp, "closeTab", { tabId: tab2Id });
    const listing = await shell(app.cdp, "listTargets", {});
    record(tag + ": closing a non-last tab affects only that tab",
      listing.windows.length === 1 && listing.windows[0].tabs.length === 1 && listing.windows[0].tabs[0].tabId === tab1Id,
      JSON.stringify(listing.windows));
    record(tag + ": the app is still running", app.proc.exitCode === null);

    await fireShell(app.cdp, "closeTab", { tabId: tab1Id });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": the last tab closing takes the window, and the last window quit exits 0",
      exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseWindowCloseTwoDirtyTabs(target) {
  const tag = target.name + " window close: 2 dirty tabs + another window open (one dialog)";
  let ctx = null;
  try {
    ctx = await setupTwoDirtyWindows(target, { label: "window-close-2-dirty", dialogs: ["review", "confirm"] });
    const { app, tab1Id, window1Id, cdp1, cdp2, cdp3 } = ctx;

    await dirtyTabForTest(cdp1);
    await dirtyTabForTest(cdp2);

    await fireEval(cdp1, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const afterReview = await pollShellState(cdp3, (l) => {
      const w1 = l.windows.find((w) => w.windowId === window1Id);
      return w1 && w1.tabs.length === 2 ? l : null;
    }, 15000).catch(() => null);
    record(tag + ": 'review' keeps window1 open with both dirty tabs",
      !!afterReview, afterReview ? "" : "window1 lost a tab or vanished after review");
    record(tag + ": the app is still running after 'review'", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
    const w1 = afterReview && afterReview.windows.find((w) => w.windowId === window1Id);
    record(tag + ": 'review' activates the first unsaved tab", !!w1 && w1.activeTabId === tab1Id, JSON.stringify(w1));

    await fireEval(cdp1, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const afterConfirm = await pollShellState(cdp3, (l) => (l.windows.every((w) => w.windowId !== window1Id) ? l : null), 20000).catch(() => null);
    record(tag + ": 'confirm' closes only window1", !!afterConfirm, afterConfirm ? "" : "window1 still present after 'confirm'");
    record(tag + ": the app is still running (window2 survives)", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
  } finally {
    if (ctx) {
      try { ctx.cdp2.close(); } catch {}
      try { ctx.cdp3.close(); } catch {}
      await teardown(ctx.app, tag);
      rmrf(ctx.app.userDataDir);
    }
  }
}

async function caseQuitTwoWindowsDirty(target) {
  const tag = target.name + " quit: dirty tabs in two windows (one answer per attempt)";
  let ctx = null;
  try {
    ctx = await setupTwoDirtyWindows(target, { label: "quit-2-windows-dirty", dialogs: ["review", "confirm"] });
    const { app, cdp1, cdp3 } = ctx;

    await dirtyTabForTest(cdp1);
    await dirtyTabForTest(cdp3);

    const seenBeforeReview = await dialogsSeen(cdp1);
    await fireEval(cdp1, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    await waitForDialogAnswered(cdp1, seenBeforeReview);
    record(tag + ": 'review' does not quit", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);

    await fireEval(cdp1, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": 'confirm' quits for real (exactly one answer per attempt was consumed)",
      exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
  } finally {
    if (ctx) {
      try { ctx.cdp2.close(); } catch {}
      try { ctx.cdp3.close(); } catch {}
      await teardown(ctx.app, tag);
      rmrf(ctx.app.userDataDir);
    }
  }
}

async function caseTearOffPreservesState(target) {
  const tag = target.name + " tear-off preserves live tab state (no reload)";
  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "tear-off" });
    await waitForRows(app.cdp, 20000);

    const tab2Id = await shell(app.cdp, "createTab", {});
    cdp2 = await connectTab(app, tab2Id);
    await waitForRows(cdp2, 20000);

    await evalPage(cdp2,
      "(function(){ var b = document.querySelector('.add-row-btn'); if (b) b.click(); return !!b; })()",
      { userGesture: true });
    await poll(cdp2, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000);
    const rowsBefore = await evalPage(cdp2, "window.__splitpageFormats.state().rows.length");
    const marker = "preserved-" + Date.now();
    await evalPage(cdp2, "window.__marker = " + JSON.stringify(marker) + "; true", { awaitPromise: false });

    const newWindowId = await shell(app.cdp, "moveTabToWindow", { tabId: tab2Id, windowId: null });
    record(tag + ": the move creates a new window", typeof newWindowId === "string" && newWindowId.length === 32, String(newWindowId));

    const tabIdAfter = await tabIdOfTarget(cdp2);
    record(tag + ": the tab keeps the same tabId after the move", tabIdAfter === tab2Id, "before=" + tab2Id + " after=" + tabIdAfter);
    const markerAfter = await evalPage(cdp2, "window.__marker");
    record(tag + ": a marker set before the move survives it (no reload)", markerAfter === marker, "before=" + marker + " after=" + markerAfter);
    const rowsAfter = await evalPage(cdp2, "window.__splitpageFormats.state().rows.length");
    record(tag + ": the edited content survives the move unchanged", rowsAfter === rowsBefore, "before=" + rowsBefore + " after=" + rowsAfter);

    const listing = await shell(app.cdp, "listTargets", {});
    const w2 = listing.windows.find((w) => w.windowId === newWindowId);
    record(tag + ": the strip records the tab under its new window", !!w2 && w2.tabs.some((t) => t.tabId === tab2Id), JSON.stringify(w2));
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
  }
}

async function caseRestoreAtLaunch(target, fixturesDir) {
  const tag = target.name + " restore at launch: two windows, order, active tab, missing file skipped";
  const fixtureKeep1 = writeFixture(fixturesDir, "case-restore-keep1.splitpage", "Restore Keep One", [["a", "b"]]);
  const fixtureKeep2 = writeFixture(fixturesDir, "case-restore-keep2.splitpage", "Restore Keep Two", [["g", "h"]]);
  const missingName = "case-restore-missing.splitpage";
  const fixtureMissing = path.join(fixturesDir, missingName);
  writeFixture(fixturesDir, missingName, "Restore Missing Doc", [["c", "d"]]);
  fs.unlinkSync(fixtureMissing);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const win1Id = newHexId(), win2Id = newHexId();
  const tab1Id = newHexId(), tab2Id = newHexId(), tab3Id = newHexId();
  writeDesktopStateFile(userDataDir, {
    version: 2,
    windows: [
      {
        windowId: win1Id, bounds: null, maximized: false, activeTabId: tab2Id,
        tabs: [
          { tabId: tab1Id, source: { kind: "file", absPath: fixtureKeep1 }, lastKnownTitle: "Saved Keep One" },
          { tabId: tab2Id, source: { kind: "file", absPath: fixtureKeep2 }, lastKnownTitle: "Restore Keep Two" }
        ]
      },
      {
        windowId: win2Id, bounds: null, maximized: false, activeTabId: tab3Id,
        tabs: [
          { tabId: tab3Id, source: { kind: "file", absPath: fixtureMissing }, lastKnownTitle: "Restore Missing Doc" }
        ]
      }
    ]
  });

  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "restore-at-launch", userDataDir });
    cdp2 = await connectTab(app, tab2Id);

    const notice = await poll(cdp2,
      "(function(){ var t=document.querySelectorAll('.toast'); for (var i=0;i<t.length;i++){ if (t[i].textContent.indexOf(" + JSON.stringify(missingName) + ")!==-1 && /missing/i.test(t[i].textContent)) return t[i].textContent; } return null; })()",
      20000).catch(() => null);
    record(tag + ": the missing file is skipped with a restore-notice toast naming it", !!notice, String(notice));

    const listing = await shell(cdp2, "listTargets", {});
    record(tag + ": both windows are reproduced", listing.windows.length === 2, JSON.stringify(listing.windows.map((w) => w.windowId)));

    const w1 = listing.windows.find((w) => w.windowId === win1Id);
    record(tag + ": window1's composition and order are reproduced (tab1 then tab2)",
      !!w1 && w1.tabs.length === 2 && w1.tabs[0].tabId === tab1Id && w1.tabs[1].tabId === tab2Id,
      JSON.stringify(w1));
    record(tag + ": window1's active tab is reproduced (tab2, not tab1)",
      !!w1 && w1.activeTabId === tab2Id, JSON.stringify(w1 && w1.activeTabId));

    const w2 = listing.windows.find((w) => w.windowId === win2Id);
    record(tag + ": window2 survives with a blank replacement for its missing-file tab",
      !!w2 && w2.tabs.length === 1 && w2.tabs[0].path === null, JSON.stringify(w2));

    const waiting = w1 && w1.tabs.find((t) => t.tabId === tab1Id);
    record(tag + ": the inactive file tab keeps its saved title and has no page yet",
      !!waiting && waiting.title === "Saved Keep One" && waiting.path === fixtureKeep1 &&
      !(await findTargetsByKind(app.port)).tabTargets.some((t) => t.tabId === tab1Id), JSON.stringify(waiting));
    await shell(cdp2, "activateTab", { tabId: tab1Id });

    const bothTitles = await pollNode(async () => {
      const l = await shell(cdp2, "listTargets", {});
      const w = l.windows.find((x) => x.windowId === win1Id);
      const t1 = w && w.tabs.find((x) => x.tabId === tab1Id);
      const t2 = w && w.tabs.find((x) => x.tabId === tab2Id);
      return t1 && t2 && t1.title === "Restore Keep One" && t2.title === "Restore Keep Two" ? { t1, t2 } : null;
    }, 20000).catch(() => null);
    record(tag + ": both restored file tabs load their documents and report their real titles",
      !!bothTitles, JSON.stringify(bothTitles));
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseRestoreDeferredTabs(target, fixturesDir) {
  const tag = target.name + " restore at launch: unopened tabs survive a crash, a close, a move and a quit";
  const files = [1, 2, 3].map((n) => writeFixture(fixturesDir, "case-deferred-" + n + ".splitpage", "Deferred " + n, [["visual " + n, "audio " + n]]));
  const bytes = files.map((file) => fs.readFileSync(file, "utf8"));
  const ids = files.map(() => newHexId());
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  writeDesktopStateFile(userDataDir, {
    version: 2,
    windows: [{
      windowId: newHexId(), bounds: null, maximized: false, activeTabId: ids[2],
      tabs: files.map((absPath, i) => ({ tabId: ids[i], source: { kind: "file", absPath }, lastKnownTitle: "Saved " + (i + 1) }))
    }]
  });
  const titleIs = (cdp, n) => poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Deferred " + n), 20000).catch(() => false);
  const pages = async (app) => (await findTargetsByKind(app.port)).tabTargets.map((t) => t.tabId);
  const savedTabs = () => readDesktopStateFile(userDataDir).windows.flatMap((w) => w.tabs.map((t) => [t.tabId, t.source.absPath]));
  let app = null;
  const conns = [];
  try {
    for (const attempt of ["first launch", "relaunch after a crash"]) {
      app = await launchApp(target, { label: "deferred-tabs", userDataDir });
      const active = await connectTab(app, ids[2]);
      conns.push(active);
      record(tag + ": " + attempt + " loads the active document", !!(await titleIs(active, 3)));
      record(tag + ": " + attempt + " makes a page for the active tab only", JSON.stringify(await pages(app)) === JSON.stringify([ids[2]]));
      if (attempt === "first launch") {
        await crashApp(app);
        app = null;
        record(tag + ": the crash leaves every tab in the saved session",
          JSON.stringify(savedTabs()) === JSON.stringify(ids.map((id, i) => [id, files[i]])), JSON.stringify(savedTabs()));
      }
    }
    const active = conns[1];
    const asked = await dialogsSeen(active);
    await shell(active, "closeTab", { tabId: ids[0] });
    await pollShellState(active, (l) => l.windows[0].tabs.length === 2);
    record(tag + ": closing an unopened tab asks nothing", await dialogsSeen(active) === asked);

    const newWindow = await shell(active, "moveTabToWindow", { tabId: ids[1], windowId: null });
    const moved = await connectTab(app, ids[1]);
    conns.push(moved);
    record(tag + ": an unopened tab moved to a new window loads its own document there", !!(await titleIs(moved, 2)));
    const listing = await shell(moved, "listTargets", {});
    record(tag + ": the moved tab keeps its id and is shown in the new window",
      listing.windows.some((w) => w.windowId === newWindow && w.activeTabId === ids[1] && w.tabs.length === 1), JSON.stringify(listing));
    await pollNode(async () => savedTabs().length === 2, 15000);
  } finally {
    for (const cdp of conns) { try { cdp.close(); } catch {} }
    if (app) await teardown(app, tag);
    if (app) {
      record(tag + ": the quit saves the two remaining tabs",
        JSON.stringify(savedTabs().sort()) === JSON.stringify([[ids[1], files[1]], [ids[2], files[2]]].sort()), JSON.stringify(savedTabs()));
    }
    record(tag + ": no file was rewritten", files.every((file, i) => fs.readFileSync(file, "utf8") === bytes[i]));
    rmrf(userDataDir);
  }
}

async function caseInactiveTabSuspension(target, fixturesDir) {
  const tag = target.name + " inactive local tab suspension";
  const marker = "Suspended original";
  const aPath = writeFixture(fixturesDir, "suspension-a.splitpage", "Suspension A",
    Array.from({ length: 300 }, (_, i) => [marker + " " + i, "audio " + i]));
  const bPath = writeFixture(fixturesDir, "suspension-b.splitpage", "Suspension B", [["Resident second", "audio"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-suspension-"));
  let app;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "tab-suspension", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm", "confirm"],
      env: { SPLITPAGE_TEST_TAB_SUSPEND_MS: "4000" }
    });
    held = await tabsHolding(app, [marker + " 0", "Resident second"], 20000);
    const a = held[marker + " 0"];
    const b = held["Resident second"];
    if (!a || !b) throw new Error("The suspension fixtures did not open");
    await shell(b.cdp, "activateTab", { tabId: b.id });
    await evalPage(b.cdp, `(() => {
      window.__desktopTest.runMenuCommand("autosave");
      window.suspensionEvents = [];
      document.addEventListener("freeze", () => window.suspensionEvents.push("freeze"));
    })()`);
    await dirtyTabForTest(b.cdp);
    await shell(b.cdp, "activateTab", { tabId: a.id });
    await evalPage(a.cdp, `(() => {
      window.suspensionEvents = [];
      document.addEventListener("freeze", () => window.suspensionEvents.push("freeze"));
      document.addEventListener("resume", () => window.suspensionEvents.push("resume"));
    })()`);
    await shell(a.cdp, "activateTab", { tabId: b.id });
    await shell(b.cdp, "activateTab", { tabId: a.id });
    await sleep(4500);
    record(tag + ": rapid reactivation cancels suspension",
      await evalPage(a.cdp, "window.suspensionEvents.length === 0"));
    const dirty = await isDirty(b.cdp);
    const dirtyEvents = await evalPage(b.cdp, "window.suspensionEvents");
    record(tag + ": the inactive dirty tab stays awake", dirty && dirtyEvents.length === 0, JSON.stringify({ dirty, dirtyEvents }));
    await shell(a.cdp, "activateTab", { tabId: b.id });
    await sleep(4500);
    const changed = splitpageFixtureText("Changed on disk", [["External edit", "audio"]]);
    fs.writeFileSync(aPath, changed, "utf8");
    await shell(b.cdp, "activateTab", { tabId: a.id });
    const resumed = await poll(a.cdp, "window.suspensionEvents.includes('resume')", 5000).catch(() => false);
    const events = await evalPage(a.cdp, "window.suspensionEvents");
    record(tag + ": clean inactive file freezes and activating it resumes the same page",
      resumed && events.includes("freeze") && !!(await waitForMarker(a.cdp, marker + " 0")),
      JSON.stringify(events) + (events.length ? "" : app.getStderr().slice(-3000)));
    record(tag + ": resuming leaves the external edit on disk",
      fs.readFileSync(aPath, "utf8") === changed);
    await shell(a.cdp, "activateTab", { tabId: b.id });
    await sleep(4500);
    fs.unlinkSync(aPath);
    await shell(b.cdp, "closeTab", { tabId: a.id });
    await pollShellState(b.cdp, (listing) => !listing.windows.some((w) => w.tabs.some((t) => t.tabId === a.id)));
    const kept = readDraftDirs(app.userDataDir)[a.id]?.current;
    record(tag + ": closing a suspended tab whose file disappeared keeps the script",
      !!kept && JSON.stringify(kept.state).includes(marker));
  } finally {
    closeHeld(held);
    if (app) await teardown(app, tag);
    rmrf(userDataDir);
  }
}

async function caseRestoreStoredServerTabs(target, fixturesDir) {
  const tag = target.name + " restore at launch: a stored server tab is dropped, the other tabs are kept";
  const fixtureA = writeFixture(fixturesDir, "case-stored-server-a.splitpage", "Stored Server Keep A", [["a", "b"]]);
  const fixtureB = writeFixture(fixturesDir, "case-stored-server-b.splitpage", "Stored Server Keep B", [["g", "h"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const marker = "MARKER-SERVER-DRAFT-" + Date.now();
  const win1Id = newHexId(), win2Id = newHexId();
  const tabA = newHexId(), tabServer1 = newHexId(), tabB = newHexId(), tabServer2 = newHexId();
  const serverSource = (id) => ({
    kind: "server", serverDocId: id, serverUrl: "https://docs.example.com/",
    tunnel: { userHost: "me@studio.example.com", remotePort: 8791, localPort: 8791 }, token: "f".repeat(64), role: "edit"
  });
  let app = null;
  let cdpB = null;
  let cdpD = null;
  try {
    app = await launchApp(target, { label: "restore-stored-server-seed", userDataDir });
    await waitForRows(app.cdp, 20000);
    const draftTabId = await tabIdOfTarget(app.cdp);
    const payload = {
      seq: 1, editSeq: 1, title: "Server Draft", docId: null, docIdWrittenOut: false,
      schema: 2, originKind: "untitled", fileId: null, fileKind: null,
      importName: null, baseLastModified: null, baseSize: null,
      stateJson: JSON.stringify({ title: "Server Draft", rows: [{ id: "r1", visualText: marker, audioText: "", status: "todo" }] }),
      baseJson: JSON.stringify({ title: "Server Draft", rows: [] })
    };
    const write = await evalPage(app.cdp, "window.splitpageDesktop.writeDraft(" + JSON.stringify(payload) + ")");
    record(tag + ": setup: a draft is written for the tab", !!write && write.ok === true, JSON.stringify(write));
    await crashApp(app);
    app = null;

    const tabDraftDir = path.join(userDataDir, "drafts", draftTabId);
    let planted = 0;
    for (const name of ["current.draft", "previous.draft"]) {
      const file = path.join(tabDraftDir, name);
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, "utf8");
      const nl = text.indexOf("\n");
      const header = JSON.parse(text.slice(0, nl));
      header.origin = Object.assign({}, header.origin, {
        kind: "server", filePath: null, fileName: null,
        server: { base: "https://docs.example.com/", docId: "doc-one", rev: 3 }
      });
      fs.writeFileSync(file, JSON.stringify(header) + text.slice(nl));
      planted++;
    }
    record(tag + ": setup: the draft header now names a server document", planted > 0, "files=" + planted);

    writeDesktopStateFile(userDataDir, {
      version: 2,
      windows: [
        {
          windowId: win1Id, bounds: null, maximized: false, activeTabId: tabB,
          tabs: [
            { tabId: tabA, source: { kind: "file", absPath: fixtureA }, lastKnownTitle: "Saved A" },
            { tabId: draftTabId, source: serverSource("doc-one"), lastKnownTitle: "Server Draft" },
            { tabId: tabServer1, source: serverSource("doc-three"), lastKnownTitle: "On the server" },
            { tabId: tabB, source: { kind: "file", absPath: fixtureB }, lastKnownTitle: "Stored Server Keep B" }
          ]
        },
        {
          windowId: win2Id, bounds: null, maximized: false, activeTabId: tabServer2,
          tabs: [{ tabId: tabServer2, source: serverSource("doc-two"), lastKnownTitle: "Also on the server" }]
        }
      ]
    });

    app = await launchApp(target, { label: "restore-stored-server", userDataDir });
    cdpB = await connectTab(app, tabB);
    await poll(cdpB, "typeof window.splitpageDesktop?.__testShell === 'function'", 20000);
    const atLaunch = (await shell(cdpB, "listTargets", {})).windows.find((w) => w.windowId === win1Id);
    record(tag + ": the active file tab is still active", !!atLaunch && atLaunch.activeTabId === tabB, JSON.stringify(atLaunch && atLaunch.activeTabId));
    await shell(cdpB, "activateTab", { tabId: tabA });
    const settled = await pollNode(async () => {
      const l = await shell(cdpB, "listTargets", {});
      const w = l.windows.find((x) => x.windowId === win1Id);
      const a = w && w.tabs.find((x) => x.tabId === tabA);
      const b = w && w.tabs.find((x) => x.tabId === tabB);
      return a && b && a.title === "Stored Server Keep A" && b.title === "Stored Server Keep B" ? l : null;
    }, 20000).catch(() => null);
    record(tag + ": the file tabs beside the server tabs load their documents", !!settled);
    const listing = settled || await shell(cdpB, "listTargets", {});
    const w1 = listing.windows.find((w) => w.windowId === win1Id);
    record(tag + ": window 1 keeps the file tabs and the draft tab in order and drops the draft-less server tab",
      !!w1 && w1.tabs.length === 3 && w1.tabs[0].tabId === tabA && w1.tabs[1].tabId === draftTabId && w1.tabs[2].tabId === tabB,
      JSON.stringify(w1));
    const w2 = listing.windows.find((w) => w.windowId === win2Id);
    record(tag + ": a window that held only a server tab comes back with one blank tab",
      !!w2 && w2.tabs.length === 1 && w2.tabs[0].path === null, JSON.stringify(w2));

    cdpD = await connectTab(app, draftTabId);
    const gotMarker = await waitForMarker(cdpD, marker, 20000);
    record(tag + ": the server-origin draft restores in its tab with its content", !!gotMarker);
    record(tag + ": the restored draft is dirty", !!(await isDirty(cdpD)));
    const draftRow = (await shell(cdpD, "listTargets", {})).windows.reduce((a, w) => a.concat(w.tabs), []).find((t) => t.tabId === draftTabId);
    record(tag + ": the restored draft has no file path", !!draftRow && draftRow.path === null, JSON.stringify(draftRow));

    const saved = await pollNode(async () => {
      const s = readDesktopStateFile(userDataDir);
      return s && !JSON.stringify(s).includes("doc-three") ? s : null;
    }, 15000).catch(() => null);
    record(tag + ": the rewritten desktop-state.json holds no server source, URL or token",
      !!saved && !/"kind":"server"|docs\.example\.com|doc-one|doc-two|doc-three|"token"|"tunnel"|f{64}/.test(JSON.stringify(saved)), JSON.stringify(saved));
  } finally {
    for (const c of [cdpB, cdpD]) if (c) { try { c.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseRecentDocuments(target, fixturesDir) {
  const tag = target.name + " recents: recorded, listed without paths, removable, capped";
  const fixtureA = writeFixture(fixturesDir, "case-recent-a.splitpage", "Recent Doc A", [["a", "b"]]);
  const fixtureB = writeFixture(fixturesDir, "case-recent-b.splitpage", "Recent Doc B", [["c", "d"]]);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const winId = newHexId();
  const tabAId = newHexId(), tabBId = newHexId();
  writeDesktopStateFile(userDataDir, {
    version: 2,
    windows: [{
      windowId: winId, bounds: null, maximized: false, activeTabId: tabAId,
      tabs: [
        { tabId: tabAId, source: { kind: "file", absPath: fixtureA }, lastKnownTitle: "Recent Doc A" },
        { tabId: tabBId, source: { kind: "file", absPath: fixtureB }, lastKnownTitle: "Saved B" }
      ]
    }]
  });

  let app = null;
  let cdp = null;
  try {
    app = await launchApp(target, { label: "recents", userDataDir });
    cdp = await connectTab(app, tabAId);

    const listed = await poll(cdp,
      "window.splitpageDesktop.listRecents().then(function(r){ return r.length === 2 ? r : null; })", 20000);
    const names = listed.map((r) => r.name).sort();
    record(tag + ": both restored documents are on the list, by file name",
      names.length === 2 && names[0] === "case-recent-a.splitpage" && names[1] === "case-recent-b.splitpage",
      JSON.stringify(names));

    await shell(cdp, "activateTab", { tabId: tabBId });
    const titles = await pollNode(async () => {
      const r = await evalPage(cdp, "window.splitpageDesktop && window.splitpageDesktop.listRecents()");
      if (!Array.isArray(r)) return null;
      const t = r.map((x) => x.title).sort();
      return t[0] === "Recent Doc A" && t[1] === "Recent Doc B" ? t : null;
    }, 20000).catch(() => null);
    record(tag + ": each entry carries the title the document actually reported",
      !!titles, JSON.stringify(titles));

    const current = await poll(cdp,
      "window.splitpageDesktop && window.splitpageDesktop.listRecents().then(function(r){ return r.length ? r : null; })", 20000);
    const keys = Object.keys(current[0] || {}).sort().join(",");
    record(tag + ": an entry is exactly {at, fileId, name, title} and nothing else",
      keys === "at,fileId,name,title", keys);
    const serialized = JSON.stringify(current);
    record(tag + ": no path, and no fragment of one, reaches the page",
      serialized.indexOf(fixturesDir) === -1 && serialized.indexOf(path.sep + "case-recent-a") === -1,
      serialized.slice(0, 400));
    record(tag + ": each fileId is an opaque 32-hex registry key, never a name",
      current.every((r) => /^[0-9a-f]{32}$/.test(r.fileId)), JSON.stringify(current.map((r) => r.fileId)));

    const onDisk = await pollNode(async () => {
      const st = readDesktopStateFile(userDataDir);
      return st && Array.isArray(st.recents) && st.recents.length === 2 ? st : null;
    }, 20000).catch(() => null);
    record(tag + ": the list is persisted in desktop-state.json", !!onDisk,
      JSON.stringify(onDisk && onDisk.recents));

    const targetId = current.find((r) => r.name === "case-recent-a.splitpage").fileId;
    const afterRemove = await pollNode(async () =>
      evalPage(cdp, "window.splitpageDesktop.removeRecent(" + JSON.stringify(targetId) + ")"), 20000);
    record(tag + ": removing one entry leaves the other",
      afterRemove.length === 1 && afterRemove[0].name === "case-recent-b.splitpage",
      JSON.stringify(afterRemove));
    const diskAfterRemove = await pollNode(async () => {
      const st = readDesktopStateFile(userDataDir);
      return st && Array.isArray(st.recents) && st.recents.length === 1 ? st : null;
    }, 15000).catch(() => null);
    record(tag + ": the removal reaches disk", !!diskAfterRemove,
      JSON.stringify(diskAfterRemove && diskAfterRemove.recents));

    const forged = await pollNode(async () =>
      evalPage(cdp, "window.splitpageDesktop.removeRecent(" + JSON.stringify("f".repeat(32)) + ")"), 20000)
      .catch(() => null);
    record(tag + ": an unknown fileId removes nothing and does not throw",
      Array.isArray(forged) && forged.length === 1, JSON.stringify(forged));

    const goneId = afterRemove[0].fileId;
    fs.unlinkSync(fixtureB);
    const rejected = await poll(cdp,
      "window.splitpageDesktop && window.splitpageDesktop.routeOpen({kind:'file', fileId:" + JSON.stringify(goneId) + "})" +
      ".then(function(){ return 'resolved'; }, function(){ return 'rejected'; })", 20000);
    record(tag + ": reopening a deleted file rejects rather than opening nothing",
      rejected === "rejected", String(rejected));

    const afterClear = await pollNode(async () => {
      const r = await evalPage(cdp, "window.splitpageDesktop.clearRecents()");
      return Array.isArray(r) ? { r } : null;
    }, 20000).then((x) => x.r);
    record(tag + ": clear empties the list", Array.isArray(afterClear) && afterClear.length === 0,
      JSON.stringify(afterClear));
    const diskAfterClear = await pollNode(async () => {
      const st = readDesktopStateFile(userDataDir);
      return st && Array.isArray(st.recents) && st.recents.length === 0 ? st : null;
    }, 15000).catch(() => null);
    record(tag + ": the clear reaches disk", !!diskAfterClear,
      JSON.stringify(diskAfterClear && diskAfterClear.recents));
  } finally {
    if (cdp) { try { cdp.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }

  const tagB = target.name + " recents: capped at 20, de-duplicated, relative paths dropped";
  const userDataDirB = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const winIdB = newHexId(), tabIdB = newHexId();
  const many = [];
  for (let i = 0; i < 25; i++) {
    many.push({ absPath: path.join(fixturesDir, "many-" + i + ".splitpage"), title: "Many " + i, at: 2000 - i });
  }
  many.splice(3, 0, { absPath: many[0].absPath, title: "Duplicate", at: 9999 });
  many.push({ absPath: "not-absolute.splitpage", title: "Relative", at: 9999 });
  many.push(null, { title: "No path at all" });
  writeDesktopStateFile(userDataDirB, {
    version: 2,
    windows: [{
      windowId: winIdB, bounds: null, maximized: false, activeTabId: tabIdB,
      tabs: [{ tabId: tabIdB, source: { kind: "blank" }, lastKnownTitle: "" }]
    }],
    recents: many
  });

  let appB = null;
  let cdpB = null;
  try {
    appB = await launchApp(target, { label: "recents-cap", userDataDir: userDataDirB });
    cdpB = await connectTab(appB, tabIdB);
    const read = await poll(cdpB,
      "window.splitpageDesktop && window.splitpageDesktop.listRecents().then(function(r){ return r.length ? r : null; })", 20000);
    record(tagB + ": capped at 20 entries", read.length === 20, String(read.length));
    const readNames = read.map((r) => r.name);
    record(tagB + ": the duplicate is collapsed to its first (most recent) entry",
      readNames.filter((n) => n === "many-0.splitpage").length === 1, JSON.stringify(readNames));
    record(tagB + ": file order is preserved (most recent first)",
      readNames[0] === "many-0.splitpage" && readNames[1] === "many-1.splitpage",
      JSON.stringify(readNames.slice(0, 3)));
    record(tagB + ": a relative path and a malformed entry are dropped",
      readNames.indexOf("not-absolute.splitpage") === -1 && read.every((r) => !!r.name),
      JSON.stringify(readNames));
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    if (appB) { await teardown(appB, tagB); rmrf(appB.userDataDir); }
    rmrf(userDataDirB);
  }
}

async function caseV1MigrationAndCorruptJson(target, fixturesDir) {
  const tagA = target.name + " v1 -> v2 migration on read, and version 2 on disk";
  const fixtureV1 = writeFixture(fixturesDir, "case-v1-migrate.splitpage", "V1 Migrated Doc", [["e", "f"]]);
  const userDataDirA = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  writeDesktopStateFile(userDataDirA, {
    lastFilePath: fixtureV1,
    windowBounds: { x: 40, y: 40, width: 1200, height: 800 },
    windowMaximized: false
  });
  let appA = null;
  try {
    appA = await launchApp(target, { label: "v1-migrate", userDataDir: userDataDirA });
    await waitForRows(appA.cdp, 20000);
    const migratedTitle = await poll(appA.cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("V1 Migrated Doc"), 20000).catch(() => null);
    record(tagA + ": the v1 file's document opens", !!migratedTitle);

    const listing = await shell(appA.cdp, "listTargets", {});
    record(tagA + ": migrates to exactly one window with one tab",
      listing.windows.length === 1 && listing.windows[0].tabs.length === 1, JSON.stringify(listing.windows));

    const onDiskAfter = await pollNode(async () => {
      const s = readDesktopStateFile(userDataDirA);
      return s && s.version === 2 ? s : null;
    }, 20000).catch(() => null);
    record(tagA + ": desktop-state.json on disk is version 2 after the migrated session is saved", !!onDiskAfter, JSON.stringify(onDiskAfter));
  } finally {
    if (appA) { await teardown(appA, tagA); rmrf(appA.userDataDir); }
    rmrf(userDataDirA);
  }

  const tagB = target.name + " corrupt desktop-state.json boots like a fresh install";
  const userDataDirB = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  fs.mkdirSync(userDataDirB, { recursive: true });
  fs.writeFileSync(path.join(userDataDirB, "desktop-state.json"), "{ this is not valid JSON", "utf8");
  let appB = null;
  try {
    appB = await launchApp(target, { label: "corrupt-state", userDataDir: userDataDirB });
    await waitForRows(appB.cdp, 20000);
    const listing = await shell(appB.cdp, "listTargets", {});
    record(tagB + ": one window, one blank tab, exactly like a fresh install",
      listing.windows.length === 1 && listing.windows[0].tabs.length === 1 &&
      listing.windows[0].tabs[0].path === null,
      JSON.stringify(listing.windows));
  } finally {
    if (appB) { await teardown(appB, tagB); rmrf(appB.userDataDir); }
    rmrf(userDataDirB);
  }
}

async function leaveNewTabPage(cdp) {
  await evalPage(cdp, "document.querySelector('#newtab-page:not([hidden]) [data-newtab-action=dismiss]')?.click(); true");
  await poll(cdp, "document.querySelector('#newtab-page')?.hidden !== false", 5000);
}

async function caseAtomicSaveKeepsBirthtime(target, fixturesDir) {
  const tag = target.name + " save-in-place birthtime agrees with the duplicate rule";
  const aPath = path.join(fixturesDir, "case-m-birthtime-a.md");
  let app = null;
  try {
    app = await launchApp(target, { label: "atomic-save-birthtime", dialogs: [aPath] });
    await waitForRows(app.cdp, 20000);
    await leaveNewTabPage(app.cdp);

    await evalPage(app.cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    let saveAsOk = false;
    for (let i = 0; i < 30 && !saveAsOk; i++) {
      if (fs.existsSync(aPath)) saveAsOk = true; else await sleep(250);
    }
    record(tag + ": setup — Save As creates A.md", saveAsOk);
    if (!saveAsOk) return;
    await sleep(300);

    const stBefore = fs.statSync(aPath);
    const birthtimeBefore = stBefore.birthtimeMs;

    await sleep(2500);

    await evalPage(app.cdp, "window.__splitpageFormats.save()");
    let onDiskAfter = null;
    for (let i = 0; i < 20 && onDiskAfter === null; i++) {
      try { onDiskAfter = fs.readFileSync(aPath, "utf8"); } catch { await sleep(250); }
    }
    record(tag + ": save-in-place writes A.md again", !!onDiskAfter);

    const stAfter = fs.statSync(aPath);
    const birthtimeAfter = stAfter.birthtimeMs;
    const preserved = birthtimeBefore === birthtimeAfter;

    const older = { docId: "d" + "a".repeat(32), homeKey: "file:c:\\x\\a.md", seq: 1, birthtimeMs: 2_000_000 };
    const newer = { docId: "d" + "a".repeat(32), homeKey: "file:c:\\x\\b.md", seq: 2, birthtimeMs: 1_000_000 };
    const verdict = await evalPage(app.cdp,
      "window.splitpageDesktop.__testDupLoser(" + JSON.stringify(older) + "," + JSON.stringify(newer) + ")");
    const mirrored = await evalPage(app.cdp,
      "window.splitpageDesktop.__testDupLoser(" + JSON.stringify(newer) + "," + JSON.stringify(older) + ")");

    record(tag + ": save-in-place " + (preserved ? "PRESERVES" : "MOVES") +
      " the file's birthtime on this filesystem, and chooseDuplicateLoser's rule " +
      "is consistent with that (a rule that trusts birthtime needs it preserved)",
      preserved || verdict === "b",
      "before=" + birthtimeBefore + " after=" + birthtimeAfter + " loser=" + verdict);

    record(tag + ": the verdict is symmetric — the same claim loses whichever way round it is asked",
      verdict !== null && mirrored !== null && verdict !== mirrored,
      "a,b=" + verdict + " b,a=" + mirrored);
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseDuplicateDocIdAcrossTabs(target, fixturesDir) {
  const tag = target.name + " duplicate document id across tabs (DOC-CLAIMS)";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const aPath = path.join(fixturesDir, "case-m-dup-a.md");
  const bPath = path.join(fixturesDir, "case-m-dup-b.md");
  let app = null;
  let cdpB = null;
  try {
    app = await launchApp(target, { label: "dup-doc-id", userDataDir, dialogs: [aPath] });
    await waitForRows(app.cdp, 20000);
    await leaveNewTabPage(app.cdp);
    const tabAId = await tabIdOfTarget(app.cdp);

    await evalPage(app.cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    let saveAsOk = false;
    for (let i = 0; i < 30 && !saveAsOk; i++) {
      if (fs.existsSync(aPath)) saveAsOk = true; else await sleep(250);
    }
    record(tag + ": setup — Save As creates A.md", saveAsOk);
    if (!saveAsOk) { await teardown(app, tag); rmrf(app.userDataDir); rmrf(userDataDir); return; }
    await sleep(300);
    const idA = await poll(app.cdp, "window.__splitpageFormats.docId()", 10000);

    await sleep(2500);
    fs.copyFileSync(aPath, bPath);
    const aBytesOriginal = fs.readFileSync(aPath);
    const bBytesAfterCopy = fs.readFileSync(bPath);

    await sendSecondInstanceTo(target, userDataDir, bPath);
    const tabBTarget = await pollNode(async () => {
      const { tabTargets } = await findTargetsByKind(app.port);
      const extra = tabTargets.filter((t) => t.tabId && t.tabId !== tabAId);
      return extra.length ? extra[0] : null;
    }, 20000).catch(() => null);
    record(tag + ": B.md opens into a new tab", !!tabBTarget);
    if (!tabBTarget) { await teardown(app, tag); rmrf(app.userDataDir); rmrf(userDataDir); return; }
    const tabBId = tabBTarget.tabId;
    cdpB = await connectTarget(tabBTarget);
    await waitForRows(cdpB, 20000);

    const homeKeyB = fileHomeKey(bPath);
    const toId = "d" + crypto.createHash("sha256")
      .update("splitpage-dup\n" + idA + "\n" + homeKeyB, "utf8").digest("hex").slice(0, 32);

    const bIdEarly = await evalPage(cdpB, "window.__splitpageFormats.docId()").catch(() => null);

    const reassigned = await poll(cdpB, "window.__splitpageFormats.docId() === " + JSON.stringify(toId), 20000).catch(() => null);
    record(tag + ": B's docId is reassigned to the predicted replacement id", !!reassigned,
      "idA=" + idA + " bIdEarly=" + bIdEarly + " toId=" + toId);

    const idAAfter = await evalPage(app.cdp, "window.__splitpageFormats.docId()");
    record(tag + ": A's docId is unchanged", idAAfter === idA, "idA=" + idA + " idAAfter=" + idAAfter);

    const eventsB = await evalPage(cdpB, "window.__splitpageFormats.docIdEvents()");
    const hasCopyEvent = Array.isArray(eventsB) &&
      eventsB.some((e) => e && e.type === "copy" && e.from === idA && e.to === toId);
    record(tag + ": B logged a history-copy event from idA to toId", hasCopyEvent, JSON.stringify(eventsB));

    const writtenOut = await evalPage(cdpB, "window.__splitpageFormats.writtenOut()");
    record(tag + ": docIdWrittenOut is false right after the reassignment (override §1 — no autosave)",
      writtenOut === false, String(writtenOut));

    const toastText = await evalPage(cdpB,
      "(function(){ var t=document.querySelectorAll('.toast'); for (var i=0;i<t.length;i++){ " +
      "if (t[i].textContent.indexOf('is a copy of')!==-1) return t[i].textContent; } return null; })()");
    record(tag + ": B shows the sticky \"is a copy of\" toast", !!toastText, String(toastText));

    record(tag + ": B.md's bytes are unchanged on disk immediately after the reassignment (no autosave)",
      fs.readFileSync(bPath).equals(bBytesAfterCopy));
    record(tag + ": A.md's bytes are unchanged on disk", fs.readFileSync(aPath).equals(aBytesOriginal));

    await evalPage(cdpB, "window.__splitpageFormats.save()");
    let bTextAfterSave = null;
    for (let i = 0; i < 30 && bTextAfterSave === null; i++) {
      try {
        const t = fs.readFileSync(bPath, "utf8");
        if (t.indexOf(toId) !== -1) bTextAfterSave = t; else await sleep(250);
      } catch { await sleep(250); }
    }
    record(tag + ": after an explicit save through B's tab, B.md contains the new id on disk", !!bTextAfterSave);
    record(tag + ": A.md's bytes are STILL unchanged after B's save", fs.readFileSync(aPath).equals(aBytesOriginal));

    await shell(app.cdp, "closeTab", { tabId: tabBId });
    await pollNode(async () => {
      const { tabTargets } = await findTargetsByKind(app.port);
      return tabTargets.some((t) => t.tabId === tabBId) ? null : true;
    }, 15000).catch(() => null);

    await sendSecondInstanceTo(target, userDataDir, bPath);
    const reopenTarget = await pollNode(async () => {
      const { tabTargets } = await findTargetsByKind(app.port);
      const extra = tabTargets.filter((t) => t.tabId && t.tabId !== tabAId && t.tabId !== tabBId);
      return extra.length ? extra[0] : null;
    }, 20000).catch(() => null);
    record(tag + ": B.md reopens", !!reopenTarget);
    let cdpReopen = null;
    if (reopenTarget) {
      cdpReopen = await connectTarget(reopenTarget);
      await waitForRows(cdpReopen, 20000);
      const keptItsId = await poll(cdpReopen,
        "window.__splitpageFormats.docId() === " + JSON.stringify(toId), 15000).catch(() => null);
      const reopenedId = await evalPage(cdpReopen, "window.__splitpageFormats.docId()").catch(() => null);
      record(tag + ": reopening B.md keeps its (already reassigned) id — no further reassignment",
        !!keptItsId, "reopenedId=" + reopenedId + " toId=" + toId);
      const reopenedEvents = await evalPage(cdpReopen, "window.__splitpageFormats.docIdEvents()").catch(() => null);
      record(tag + ": no new copy event fires on reopen (its id no longer collides with A's)",
        Array.isArray(reopenedEvents) && reopenedEvents.length === 0, JSON.stringify(reopenedEvents));
      try { cdpReopen.close(); } catch {}
    }

    try { if (cdpB) cdpB.close(); } catch {}
    cdpB = null;

    const preQuitListing = await shell(app.cdp, "listTargets", {}).catch((e) => ({ error: String(e && e.message || e) }));
    await teardown(app, tag + " (pre-quit)");
    app = null;
    let persistedAtQuit = null;
    try { persistedAtQuit = JSON.parse(fs.readFileSync(path.join(userDataDir, "desktop-state.json"), "utf8")); }
    catch (e) { persistedAtQuit = { error: String(e && e.message || e) }; }

    const appRestored = await launchApp(target, { label: "dup-doc-id-restore", userDataDir });
    try {
      const lostPaths = async () => {
        const lost = [];
        const sampleUntil = Date.now() + 4000;
        while (Date.now() < sampleUntil) {
          const l = await shell(appRestored.cdp, "listTargets", {}).catch(() => null);
          const tabs = (l && l.windows && l.windows[0] && l.windows[0].tabs) || [];
          for (const t of tabs) {
            if (!t.path && !lost.some((x) => x.tabId === t.tabId)) lost.push({ tabId: t.tabId, pristine: t.pristine, title: t.title });
          }
          await sleep(50);
        }
        return lost;
      };
      const pathLost = await lostPaths();
      record(tag + ": main never loses a restored tab's path while its page boots (invariant #42)",
        pathLost.length === 0, JSON.stringify(pathLost));
      await waitForRows(appRestored.cdp, 20000);
      const listing = await shell(appRestored.cdp, "listTargets", {});
      const w = listing.windows[0];
      const restoredA = w && w.tabs.find((t) => t.path && path.resolve(t.path).toLowerCase() === path.resolve(aPath).toLowerCase());
      const restoredB = w && w.tabs.find((t) => t.path && path.resolve(t.path).toLowerCase() === path.resolve(bPath).toLowerCase());
      let pageViews = null;
      if (!(restoredA && restoredB) && w && Array.isArray(w.tabs)) {
        pageViews = [];
        for (const t of w.tabs) {
          let c = null;
          try {
            c = await connectTab(appRestored, t.tabId);
            pageViews.push({ tabId: t.tabId, page: await evalPage(c,
              "JSON.stringify({home: window.__hostedTest && window.__hostedTest.home && window.__hostedTest.home(), " +
              "intent: window.splitpageDesktop && window.splitpageDesktop.launchIntent || null, " +
              "docId: window.__splitpageFormats && window.__splitpageFormats.docId()})") });
          } catch (e) { pageViews.push({ tabId: t.tabId, error: String(e && e.message || e) }); }
          finally { try { if (c) c.close(); } catch {} }
        }
      }
      record(tag + ": quit + relaunch restores both A.md and B.md tabs", !!restoredA && !!restoredB,
        JSON.stringify(w) + (restoredA && restoredB ? "" :
          " || before quit, main held: " + JSON.stringify(preQuitListing) +
          " || desktop-state.json after quit: " + JSON.stringify(persistedAtQuit) +
          " || each restored page: " + JSON.stringify(pageViews)));
      if (restoredA && restoredB) {
        await shell(appRestored.cdp, "activateTab", { tabId: restoredA.tabId });
        const lostWhenShown = await lostPaths();
        record(tag + ": main never loses a path while an unopened tab's page boots when it is first shown (invariant #42)",
          lostWhenShown.length === 0, JSON.stringify(lostWhenShown));
        const cdpRA = await connectTab(appRestored, restoredA.tabId);
        const cdpRB = await connectTab(appRestored, restoredB.tabId);
        await waitForRows(cdpRA, 20000);
        await waitForRows(cdpRB, 20000);
        const idARestored = await poll(cdpRA, "window.__splitpageFormats.docId()", 15000).catch(() => null);
        const idBRestored = await poll(cdpRB, "window.__splitpageFormats.docId()", 15000).catch(() => null);
        record(tag + ": after quit+restore, A keeps its id", idARestored === idA, String(idARestored));
        record(tag + ": after quit+restore, B keeps its reassigned id with no further reassignment",
          idBRestored === toId, String(idBRestored));
        const eventsRB = await evalPage(cdpRB, "window.__splitpageFormats.docIdEvents()").catch(() => null);
        record(tag + ": no new copy event after quit+restore",
          Array.isArray(eventsRB) && eventsRB.length === 0, JSON.stringify(eventsRB));
        try { cdpRA.close(); } catch {}
        try { cdpRB.close(); } catch {}
      }
    } finally {
      await teardown(appRestored, tag + " (post-restore)");
      rmrf(appRestored.userDataDir);
    }
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseNativeReplicaKeyStore(target) {
  const tag = target.name + " native replica OS key store";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-replica-"));
  const name = "local-fixture/key-store";
  const credential = crypto.randomBytes(32).toString("base64url");
  const digest = crypto.createHash("sha256").update(credential).digest();
  const directory = path.join(userDataDir, "native-replicas", crypto.createHash("sha256").update(name).digest("hex"));
  let app;
  const logs = [];
  async function call(action) {
    const expression = "(async function (name, credential) { try { " +
      "const invoke = request => window.splitpageDesktop.nativeReplica(request); " +
      "const opened = await invoke(['open', name]); if (opened.kind !== 'opened') return false; " +
      "const lease = opened.lease; try { " + action +
      " } finally { await invoke(['close', name, lease]); } " +
      "} catch { return false; } })(" + JSON.stringify(name) + ", " + JSON.stringify(credential) + ")";
    return evalPage(app.cdp, expression);
  }
  try {
    app = await launchApp(target, { label: "native-replica-first", userDataDir });
    await waitForRows(app.cdp);
    const joined = await call("return (await invoke(['join', name, lease, credential])).kind === 'stored' && " +
      "(await invoke(['write', name, lease, 1, false, new Uint8Array([0, 0])])).kind === 'stored';");
    record(tag + ": production IPC writes membership and replica", joined === true);
    if (!joined) return;
    const encrypted = fs.readFileSync(path.join(directory, "membership"));
    record(tag + ": membership file contains ciphertext", !encrypted.includes(credential) && !encrypted.includes(digest));
    await teardown(app, tag + " first quit", { expectExitCode: 0 });
    logs.push(app.getStdout(), app.getStderr());
    app = null;
    app = await launchApp(target, { label: "native-replica-reopen", userDataDir });
    await waitForRows(app.cdp);
    const reopened = await call("const membership = await invoke(['membership', name, lease]); " +
      "const replica = await invoke(['read', name, lease, null]); " +
      "return membership.kind === 'membership' && membership.record?.token === credential && membership.record.role === 'guest' && replica.kind === 'read' && " +
      "replica.entries.length === 1 && replica.entries[0].generation === 1 && " +
      "(await invoke(['forget', name, lease])).kind === 'stored';");
    record(tag + ": restart decrypts and restores, then erases under the writer lease", reopened === true && !fs.existsSync(directory));
  } finally {
    if (app) {
      await teardown(app, tag + " final quit", { expectExitCode: 0 });
      logs.push(app.getStdout(), app.getStderr());
    }
    record(tag + ": shell logs exclude the credential and its hash",
      !logs.some(log => [credential, digest.toString("hex"), digest.toString("base64url")].some(secret => log.includes(secret))));
    rmrf(userDataDir);
  }
}

function collaborationBuild(target) {
  if (target.kind !== "dev") return { collabUi: true, testRelay: target.variant === "test" };
  const marker = path.join(DESKTOP_DIR, ".build", "collaboration.json");
  const setting = fs.existsSync(marker) ? JSON.parse(fs.readFileSync(marker, "utf8")) : {};
  return { collabUi: setting.collabUi === true, testRelay: setting.collabUi === true && setting.testRelay === true };
}

const TEST_RELAY = fileURLToPath(new URL("../../tests/adapters/collab/native/server-process.ts", import.meta.url));
const RELAY_MODULES = path.join(DESKTOP_DIR, "..", "collab-server", "node_modules");

function forkTestRelay(env) {
  const relay = fork(TEST_RELAY, { env: { ...process.env, ...env }, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = "";
  relay.stderr.on("data", chunk => { if (stderr.length < 8000) stderr += chunk; });
  const started = new Promise((resolve, reject) => {
    const settle = () => {
      clearTimeout(timer);
      relay.off("message", onMessage);
      relay.off("close", onClose);
      relay.off("error", onError);
    };
    const fail = reason => {
      settle();
      const missing = fs.existsSync(RELAY_MODULES) ? "" : " collab-server/node_modules is missing: run `npm ci` in collab-server/.";
      const lines = stderr.trim().split(/\r?\n/).filter(Boolean);
      const output = lines.find(line => /^\w*Error\b/.test(line)) || lines.slice(-3).join(" | ");
      reject(new Error("The test relay did not start: " + reason + "." + missing + (output ? " Relay stderr: " + output : "")));
    };
    const onMessage = message => { settle(); resolve(message); };
    const onClose = (code, signal) => fail("it exited with " + (signal || "code " + code) + " before it reported its port");
    const onError = error => fail(error.message);
    // why: AbortSignal.timeout's timer does not hold the event loop, so a relay that died let the smoke exit 0 mid-run.
    const timer = setTimeout(() => fail("it reported no port within 10 s"), 10_000);
    relay.on("message", onMessage);
    relay.on("close", onClose);
    relay.on("error", onError);
  });
  started.catch(() => {});
  return { relay, started };
}

async function caseRelayOwnerSetup(target) {
  const tag = target.name + " relay owner setup";
  const secret = crypto.randomBytes(32).toString("base64url");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-relay-"));
  const { collabUi: enabled, testRelay } = collaborationBuild(target);
  let authenticated = 0;
  const relay = http.createServer((request, response) => {
    const allowed = request.method === "GET" && request.url === "/api/status" && request.headers.authorization === "Bearer " + secret;
    if (allowed) authenticated++;
    response.writeHead(allowed ? 200 : 401, { "Content-Type": "application/json" }).end("{}");
  });
  await new Promise(resolve => relay.listen(0, "127.0.0.1", resolve));
  let app;
  let setup;
  try {
    app = await launchApp(target, { label: "relay-setup", userDataDir });
    await waitForRows(app.cdp);
    await evalPage(app.cdp, "document.getElementById('btn-file').click(); document.getElementById('menu-settings').click()");
    await poll(app.cdp, modalShownExpr("settings-modal"));
    const exposed = await evalPage(app.cdp, "!!window.splitpageDesktop.relayOwner && !!document.querySelector('#settings-collaboration-address')");
    record(tag + ": Settings and the bridge follow the build setting", exposed === enabled);
    if (!enabled || !exposed) return;
    await evalPage(app.cdp, "document.getElementById('settings-relay-setup').click()");
    const setupTarget = await pollNode(async () => {
      const { body } = await fetchJson("http://127.0.0.1:" + app.port + "/json");
      return body.find(item => item.url === "splitpage://relay-setup/index.html" && item.webSocketDebuggerUrl);
    });
    setup = await connectTarget(setupTarget);
    await poll(setup, "document.querySelector('#relay-secret')?.type === 'password'");
    record(tag + ": setup opens with a blank password and no desktop bridge",
      await evalPage(setup, "document.querySelector('#relay-secret').value === '' && window.splitpageDesktop === undefined"));
    const address = "http://127.0.0.1:" + relay.address().port;
    try {
      await evalPage(setup, `document.querySelector('#relay-address').value = ${JSON.stringify(address)};
        document.querySelector('#relay-secret').value = ${JSON.stringify(secret)};
        document.querySelector('form').requestSubmit(); true`);
    } catch {
      record(tag + ": submitted the setup form", false);
      return;
    }
    if (!testRelay) {
      await poll(setup, "document.querySelector('#feedback').textContent === 'Enter an HTTPS relay address.'");
      record(tag + ": a release build refuses the loopback test relay",
        !fs.existsSync(path.join(userDataDir, "relay-owner.enc")) && authenticated === 0);
      return;
    }
    await poll(app.cdp, "document.querySelector('#settings-collaboration-address')?.textContent.includes(" + JSON.stringify(address) + ")");
    const encrypted = fs.readFileSync(path.join(userDataDir, "relay-owner.enc"));
    record(tag + ": the OS key store encrypted the saved settings", !encrypted.includes(secret) && !encrypted.includes(address));
    await evalPage(app.cdp, "document.getElementById('settings-relay-test').click()");
    await poll(app.cdp, "document.querySelector('#settings-collaboration-address').parentElement.querySelector('[role=status]').textContent === 'Connected to the relay.'");
    record(tag + ": main reached the relay with the stored secret", authenticated === 1);
    await evalPage(app.cdp, "document.getElementById('settings-relay-clear').click()");
    await poll(app.cdp, "document.querySelector('#settings-collaboration-address').textContent === 'No relay configured.'");
    record(tag + ": Clear removed the settings", !fs.existsSync(path.join(userDataDir, "relay-owner.enc")));
  } finally {
    setup?.close();
    if (app) {
      await teardown(app, tag + " quit", { expectExitCode: 0 });
      record(tag + ": desktop logs exclude the secret", !app.getStdout().includes(secret) && !app.getStderr().includes(secret));
    }
    relay.close();
    rmrf(userDataDir);
  }
}

async function caseRelayAccountEnrolment(target) {
  if (!collaborationBuild(target).testRelay) return;
  const tag = target.name + " relay account enrolment";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-account-"));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-account-relay-"));
  const secret = crypto.randomBytes(32).toString("base64url");
  const { relay, started } = forkTestRelay({
    SPLITPAGE_DATA_DIR: data, SPLITPAGE_PORT: "0", SPLITPAGE_ALLOWED_ORIGINS: "splitpage://app",
    SPLITPAGE_DEPLOYMENT_ID: "desktop-accounts", SPLITPAGE_MANAGEMENT_SECRET: secret
  });
  let app;
  let code;
  const openSettings = "document.getElementById('btn-file').click(); document.getElementById('menu-settings').click()";
  const enrolled = "document.querySelector('#settings-account-name')?.textContent==='Signed in as Desktop account'";
  try {
    const port = await started;
    if (!Number.isInteger(port)) throw new Error("The account relay did not report its port.");
    const address = "http://127.0.0.1:" + port;
    const manage = (pathname, payload) => fetch(address + "/api/" + pathname, {
      method: "POST", headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
      body: payload ? JSON.stringify(payload) : null
    });
    const created = await manage("accounts", { displayName: "Desktop account" });
    if (!created.ok) throw new Error("Could not create the fixture account.");
    const { accountId } = await created.json();
    const issued = await manage(`accounts/${accountId}/enrolments`);
    if (!issued.ok) throw new Error("Could not mint the fixture enrolment.");
    ({ code } = await issued.json());
    app = await launchApp(target, { label: "relay-account-enrolment", userDataDir });
    await waitForRows(app.cdp);
    await evalPage(app.cdp, openSettings);
    await poll(app.cdp, "document.getElementById('settings-account-code') !== null");
    try {
      await evalPage(app.cdp, `document.getElementById('settings-account-code').value=${JSON.stringify(address + "/?enrol#" + code)};true`);
    } catch {
      throw new Error("Could not paste the enrolment link.");
    }
    await evalPage(app.cdp, "document.getElementById('settings-account-enrol').click()");
    await poll(app.cdp, enrolled);
    await poll(app.cdp, "document.querySelector('#settings-account-name+ul')?.textContent.includes('Desktop (this device)')");
    record(tag + ": a pasted link enrols and lists the current device", true);
    record(tag + ": the enrolment field clears after submission", await evalPage(app.cdp, "document.getElementById('settings-account-code').value === ''"));
    const stores = fs.readdirSync(path.join(userDataDir, "relay-accounts"));
    record(tag + ": enrolment writes one encrypted account file", stores.length === 1 && stores[0].endsWith(".enc"));
    await evalPage(app.cdp, "document.querySelector('[data-account-action=add-device]').click()");
    await poll(app.cdp, "/^ae_[A-Za-z0-9_-]{43}$/.test(document.getElementById('settings-account-issued')?.value)");
    record(tag + ": the enrolled device can mint an add-device code", true);
    await teardown(app, tag + " before relaunch", { expectExitCode: 0 });
    const enrolmentLogs = app.getStdout() + app.getStderr();
    record(tag + ": initial process logs exclude the enrolment code", !enrolmentLogs.includes(code));
    app = await launchApp(target, { label: "relay-account-relaunch", userDataDir });
    await waitForRows(app.cdp);
    await evalPage(app.cdp, openSettings);
    await poll(app.cdp, enrolled);
    record(tag + ": the account is available after relaunch", true);
    await evalPage(app.cdp, "document.querySelector('[data-account-action=sign-out]').click()");
    await poll(app.cdp, "document.getElementById('settings-account-form')?.parentElement.textContent.includes('Signed out on this device.')");
    record(tag + ": sign-out erases the encrypted account file", fs.readdirSync(path.join(userDataDir, "relay-accounts")).length === 0);
  } finally {
    if (app) {
      await teardown(app, tag, { expectExitCode: 0 });
      const logs = app.getStdout() + app.getStderr();
      record(tag + ": logs exclude the enrolment code", !code || !logs.includes(code));
    }
    if (relay.connected) relay.send("stop", () => {});
    if (!await waitForExit(relay, 5000)) {
      relay.kill();
      await waitForExit(relay, 5000);
    }
    rmrf(userDataDir);
    rmrf(data);
  }
}

async function caseShareScript(target, fixturesDir) {
  const tag = target.name + " sharing a script";
  if (!collaborationBuild(target).testRelay) return;
  const fixture = writeFixture(fixturesDir, "share-original.splitpage", "Sharing fixture", [["Original visual", "Original narration"]]);
  const mediaFolder = path.join(fixturesDir, "project media");
  fs.mkdirSync(mediaFolder);
  const clip = path.join(mediaFolder, "take.mp4");
  fs.writeFileSync(clip, "clip");
  fs.writeFileSync(path.join(mediaFolder, "notes.pdf"), "notes");
  const script = JSON.parse(fs.readFileSync(fixture, "utf8"));
  script.rows[0].imageLinks = [{ name: "take.mp4", size: 4, poster: true }, { name: "notes.pdf", size: 5 }];
  fs.writeFileSync(fixture, JSON.stringify(script));
  const original = fs.readFileSync(fixture);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-share-relay-"));
  const secret = crypto.randomBytes(32).toString("base64url");
  const { relay, started } = forkTestRelay({
    SPLITPAGE_DATA_DIR: data, SPLITPAGE_PORT: "0", SPLITPAGE_ALLOWED_ORIGINS: "splitpage://app",
    SPLITPAGE_DEPLOYMENT_ID: "desktop-smoke", SPLITPAGE_MANAGEMENT_SECRET: secret
  });
  let app, setup, second, guest, restarted, legacy;
  const launched = [];
  const launch = async options => { const client = await launchApp(target, options); launched.push(client); return client; };
  const password = "Desktop share " + crypto.randomUUID();
  const rotatedPassword = "Desktop restart " + crypto.randomUUID();
  const copyPath = path.join(fixturesDir, "shared-export.splitpage");
  const stoppedPath = path.join(fixturesDir, "stopped-sharing.splitpage");
  function relayMessage(matches) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        relay.off("message", read);
        reject(new Error("The relay did not report the expected event."));
      }, 10000);
      function read(message) {
        if (!matches(message)) return;
        clearTimeout(timer);
        relay.off("message", read);
        resolve(message);
      }
      relay.on("message", read);
    });
  }
  async function configure(app, address) {
    const { cdp } = app;
    await evalPage(cdp, "void window.splitpageDesktop.relayOwner.open()");
    setup = await connectTarget(await pollNode(async () => {
      const { body } = await fetchJson("http://127.0.0.1:" + app.port + "/json");
      return body.find(item => item.url === "splitpage://relay-setup/index.html" && item.webSocketDebuggerUrl);
    }));
    await poll(setup, "document.readyState === 'complete' && document.querySelector('#relay-secret')?.type === 'password'");
    try {
      await evalPage(setup, `document.querySelector('#relay-address').value = ${JSON.stringify(address)};
        document.querySelector('#relay-secret').value = ${JSON.stringify(secret)};
        document.querySelector('form').requestSubmit(); true`);
    } catch { }
    await poll(cdp, `window.splitpageDesktop.relayOwner.status().then(result => result.address === ${JSON.stringify(address)})`);
    setup.close();
    setup = undefined;
  }
  const control = name => `document.querySelector('#shared-popover [data-sharing="${name}"]')`;
  const popoverOpen = "document.querySelector('#shared-popover')?.matches(':popover-open')";
  const connected = "document.querySelector('#shared-popover [data-connection]')?.textContent === 'Connected'";
  async function openPopover(cdp) {
    if (!await evalPage(cdp, popoverOpen)) await evalPage(cdp, "document.getElementById('shared-pill').click()");
    await poll(cdp, popoverOpen);
  }
  async function clickControl(cdp, name) {
    await poll(cdp, `${control(name)} && !${control(name)}.hidden && !${control(name)}.disabled`);
    await evalPage(cdp, `${control(name)}.click()`);
  }
  async function join(app, link) {
    const script = link.searchParams.get("join");
    const endpoint = link.origin.replace(/^http/, "ws");
    const entry = { deployment: "desktop-smoke", script, invitation: { token: link.hash.slice(1) }, relayUrl: endpoint };
    const result = await evalPage(app.cdp, `window.__sharedTest.enterRetained(${JSON.stringify(entry)})`);
    if (!result?.ok) throw new Error("Could not join the smoke-test shared script: " + JSON.stringify(result));
    await poll(app.cdp, connected);
  }
  async function edit(app, text) {
    await evalPage(app.cdp, `(() => {
      const field = document.querySelector('#rows .audio-cell .cell-editable');
      field.focus();
      const selection = getSelection();
      selection.selectAllChildren(field);
      selection.collapseToEnd();
    })()`);
    await app.cdp.send("Input.insertText", { text: " " + text });
    await evalPage(app.cdp, "document.activeElement.blur()");
    await contains(app, text);
  }
  function contains(app, text) {
    return poll(app.cdp, `window.__sharedTest.read().app?.rows[0]?.audioText.includes(${JSON.stringify(text)})`);
  }
  async function confirm(cdp, name, accepts) {
    await evalPage(cdp, `window.confirm = message => { window.sharingConfirmation = message; return ${accepts}; };`);
    await clickControl(cdp, name);
    return evalPage(cdp, "window.sharingConfirmation");
  }
  async function shareCurrent(cdp) {
    await evalPage(cdp, "document.querySelector('#btn-file').click(); document.querySelector('[data-file-action=share-script]').click()");
    await poll(cdp, "document.querySelector('[data-share=start]:not([hidden])')");
    await evalPage(cdp, "document.querySelector('[data-share=start]').click()");
    await poll(cdp, "document.querySelector('[data-share=copy]:not([hidden])')", 40_000);
    return new URL(await evalPage(cdp, "document.querySelector('#share-script-link input').value"));
  }
  try {
    const port = await started;
    if (typeof port !== "number") throw new Error("The test relay did not report its port.");
    const address = "http://127.0.0.1:" + port;
    app = await launch({ label: "share-script", fixtures: [fixture], dialogs: [copyPath, "cancel", "confirm"] });
    const { cdp } = app;
    await waitForRows(cdp);
    await poll(cdp, "window.__splitpageFormats.state().title === 'Sharing fixture'");
    const sourceId = await evalPage(cdp, "window.__splitpageFormats.state().docId");
    const toolbarChildren = "Array.from(document.querySelector('.topbar .toolbar').children, node => node.id || '.' + node.classList[0])";
    const standaloneToolbar = await evalPage(cdp, toolbarChildren);
    record(tag + ": the standalone toolbar has no collaboration controls", !standaloneToolbar.includes("shared-pill"));
    await evalPage(cdp, "document.querySelector('#btn-file').click()");
    const available = await evalPage(cdp, "!!document.querySelector('#file-menu [data-file-action=share-script]:not([hidden])')");
    record(tag + ": standalone desktop has the Collaborate group and share action", available === true);
    if (!available) return;
    record(tag + ": File menu can open the Join screen", await evalPage(cdp,
      "document.querySelector('[data-file-action=join-script]').click(); !!document.querySelector('#join-script-link:not(:disabled)')"));
    await evalPage(cdp, "document.querySelector('#join-script-modal [data-dialog-cancel]').click(); document.querySelector('#btn-file').click()");
    await evalPage(cdp, "document.querySelector('[data-file-action=share-script]').click()");
    await poll(cdp, "document.querySelector('#share-script-status')?.textContent === 'Sharing needs a relay.'");
    await evalPage(cdp, "document.querySelector('[data-share=settings]').click()");
    await poll(cdp, "document.getElementById('settings-relay-setup') === document.activeElement");
    record(tag + ": setup guidance opens Collaboration settings", true);
    await evalPage(cdp, "document.getElementById('settings-relay-setup').click()");
    setup = await connectTarget(await pollNode(async () => {
      const { body } = await fetchJson("http://127.0.0.1:" + app.port + "/json");
      return body.find(item => item.url === "splitpage://relay-setup/index.html" && item.webSocketDebuggerUrl);
    }));
    await poll(setup, "document.querySelector('#relay-secret')?.type === 'password'");
    try {
      await evalPage(setup, `document.querySelector('#relay-address').value = ${JSON.stringify(address)};
        document.querySelector('#relay-secret').value = ${JSON.stringify(secret)};
        document.querySelector('form').requestSubmit(); true`);
    } catch { }
    await poll(cdp, "document.querySelector('#settings-collaboration-address')?.textContent.startsWith('Relay configured')");
    await evalPage(cdp, "document.querySelector('#settings-modal [data-settings-action=close]').click()");
    await poll(cdp, "document.getElementById('settings-modal').hidden");
    await evalPage(cdp, "document.querySelector('#btn-file').click(); document.querySelector('#menu-command').click()");
    await poll(cdp, "document.querySelector('#cmdk [data-cmd=share-script]')?.textContent.includes('Share this script')");
    record(tag + ": command menu offers Join a shared script", await evalPage(cdp,
      "document.querySelector('#cmdk [data-cmd=join-script]')?.textContent.includes('Join a shared script')"));
    await evalPage(cdp, "document.querySelector('#cmdk [data-cmd=share-script]').click()");
    await poll(cdp, "document.querySelector('[data-share=start]:not([hidden])')");
    await evalPage(cdp, "document.querySelector('[data-share=start]').click()");
    await poll(cdp, "document.querySelector('[data-share=copy]:not([hidden])')", 40_000);
    const link = new URL(await evalPage(cdp, "document.querySelector('#share-script-link input').value"));
    record(tag + ": guest link has the relay origin, a script id and a fragment credential",
      link.origin === address && /^[a-f0-9-]{36}$/.test(link.searchParams.get("join")) && /^#[A-Za-z0-9_-]{43}$/.test(link.hash));
    record(tag + ": Copy link sends the displayed guest URL to the clipboard",
      await evalPage(cdp, `(async function () {
        let written = "";
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { async writeText(value) { written = value; } } });
        document.querySelector('[data-share=copy]').click();
        await Promise.resolve();
        return written === document.querySelector('#share-script-link input').value &&
          document.querySelector('#share-script-status').textContent === "Link copied.";
      })()`));
    record(tag + ": the shared editor holds the original script", await evalPage(cdp,
      "(() => { const script = window.__sharedTest.read().app; return script.title === 'Sharing fixture' && script.rows[0].audioText.includes('Original narration'); })()"));
    await pollNode(async () => {
      const { body } = await fetchJson(address + "/api/status", { headers: { Authorization: "Bearer " + secret } });
      return body?.connections?.authenticated > 0;
    }, 10_000);
    record(tag + ": the shared editor connected to the relay under the desktop CSP", true);
    const name = "desktop-smoke/" + link.searchParams.get("join");
    const replica = path.join(app.userDataDir, "native-replicas", crypto.createHash("sha256").update(name).digest("hex"));
    const journal = JSON.parse(fs.readFileSync(path.join(app.userDataDir, "relay-owner-shares.json"), "utf8"));
    record(tag + ": the handoff completes with an encrypted membership and no pending creation",
      fs.existsSync(path.join(replica, "membership")) && journal.pending.length === 0 &&
      !fs.readFileSync(path.join(replica, "membership")).includes(link.hash.slice(1)));
    await evalPage(cdp, "document.querySelector('[data-share=close]').click(); document.querySelector('#btn-file').click()");
    record(tag + ": the File menu hides sharing once the tab is shared",
      await evalPage(cdp, "document.querySelector('[data-file-action=share-script]') === null"));
    const sharedToolbar = await evalPage(cdp, toolbarChildren);
    const pillAt = sharedToolbar.indexOf("shared-pill");
    const sharedAdditionsOk = pillAt >= 0 && sharedToolbar[pillAt + 1] === ".shared-avatars" &&
      JSON.stringify(sharedToolbar.toSpliced(pillAt, 2)) === JSON.stringify(standaloneToolbar);
    record(tag + ": the Shared pill and its people icons are the only toolbar additions", sharedAdditionsOk,
      sharedAdditionsOk ? "" : "standalone " + JSON.stringify(standaloneToolbar) + ", shared " + JSON.stringify(sharedToolbar));
    record(tag + ": the shared File menu offers the requested actions and hides standalone saving controls", await evalPage(cdp,
      `(() => {
        const item = id => document.querySelector('#file-menu [data-file-action="' + id + '"]');
        return ['save-as','export','find','history','sharing-and-people','leave-shared-script'].every(id => item(id) && !item(id).hidden)
          && item('autosave').hidden && item('create-bundle').hidden;
      })()`));
    await poll(cdp, "document.querySelector('#fm-card-meta').textContent.includes('share-original.splitpage')");
    await evalPage(cdp, "document.querySelector('[data-file-action=sharing-and-people]').click()");
    await poll(cdp, popoverOpen);
    await evalPage(cdp, "Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value) { window.lastSharedCopy = value; } } })");
    await clickControl(cdp, "copy");
    await poll(cdp, `window.lastSharedCopy === ${JSON.stringify(link.href)}`);
    record(tag + ": the owner popover copies the current guest link", true);
    await clickControl(cdp, "save");
    await pollNode(() => fs.existsSync(copyPath));
    record(tag + ": Save a copy writes a script with the shared content", fs.readFileSync(copyPath, "utf8").includes("Original narration"));
    await new Promise(resolve => setTimeout(resolve, 2200));
    record(tag + ": sharing left the source file byte-for-byte unchanged", fs.readFileSync(fixture).equals(original));
    await Promise.all([
      relayMessage(message => message === `stored:${link.searchParams.get("join")}`),
      edit(app, "Written to the file copy")
    ]);
    await pollNode(() => fs.readFileSync(fixture, "utf8").includes("Written to the file copy"), 35_000);
    const copied = fs.readFileSync(fixture, "utf8");
    record(tag + ": the idle write keeps the file's document ID and excludes the invitation credential",
      JSON.parse(copied).docId === sourceId && !copied.includes(link.hash.slice(1)));
    await evalPage(cdp, "document.querySelector('#btn-file').click(); document.querySelector('[data-file-action=history]').click()");
    await poll(cdp, "document.querySelector('[data-shared-version=\"1\"]')");
    await evalPage(cdp, "document.querySelector('[data-shared-version=\"1\"]').click()");
    await poll(cdp, "document.querySelector('.shared-history-preview article')?.textContent.includes('Original narration')");
    record(tag + ": the desktop preview worker opens a snapshot under the app scheme",
      await evalPage(cdp, "location.protocol === 'splitpage:' && document.querySelector('.shared-history-preview').getAttribute('contenteditable') === 'false'"));
    await evalPage(cdp, "document.querySelector('#history-close').click()");
    const legacyPath = path.join(fixturesDir, "legacy-source.html");
    const legacyBytes = '<!doctype html><script id="state-data" type="application/json">' + original.toString("utf8") + '</script>';
    fs.writeFileSync(legacyPath, legacyBytes, "utf8");
    legacy = await launch({ label: "share-legacy", fixtures: [legacyPath] });
    await poll(legacy.cdp, "window.__splitpageFormats.state().title === 'Sharing fixture'");
    await configure(legacy, address);
    await shareCurrent(legacy.cdp);
    record(tag + ": sharing an HTML source creates no file copy",
      !JSON.parse(fs.readFileSync(path.join(legacy.userDataDir, "desktop-state.json"), "utf8")).sharedFileCopies?.length
      && fs.readFileSync(legacyPath, "utf8") === legacyBytes);
    await evalPage(legacy.cdp, "document.querySelector('[data-share=close]').click()");

    second = await launch({ label: "share-second", fixtures: [fixture], dialogs: [stoppedPath] });
    const saved = path.join(fixturesDir, "guest-copy.splitpage");
    guest = await launch({ label: "join-script", dialogs: [mediaFolder, "link-media", saved, "confirm"] });
    const guestPage = guest.cdp;
    await waitForRows(guestPage);
    await evalPage(guestPage, "window.__onboarding.autoShowDecided()");
    await evalPage(guestPage, "document.querySelector('#onboarding-modal:not([hidden]) [data-onboard-action=skip]')?.click()");
    const entry = "#newtab-page [data-newtab-action=join-script]";
    await poll(guestPage, "!document.querySelector('#newtab-page').hidden && !!document.querySelector(" + JSON.stringify(entry) + ")");
    record(tag + ": New Tab opens the link input beside Open a file", await evalPage(guestPage,
      "document.querySelector(" + JSON.stringify(entry) + ").click(); !!document.querySelector('#join-script-link:not(:disabled)')"));
    try {
      await evalPage(guestPage, "document.querySelector('#join-script-link').value=" + JSON.stringify(link.href) +
        "; document.querySelector('#join-script-modal [type=submit]').click()");
    } catch { record(tag + ": desktop submitted the link", false); return; }
    await poll(guestPage, "document.querySelector('#join-script-summary h3')?.textContent === 'Sharing fixture'");
    await evalPage(guestPage, "document.querySelector('#join-script-name').value='Guest Editor'; document.querySelector('#join-script-modal [type=submit]').click()");
    try {
      await poll(guestPage, "!document.querySelector('#join-script-modal') && window.__sharedTest.read().app?.title === 'Sharing fixture'");
    } catch (error) {
      const status = await evalPage(guestPage, "({ status: document.querySelector('#join-script-status')?.textContent, " +
        "title: window.__sharedTest.read().app?.title, overlays: [...document.querySelectorAll('.modal-backdrop:not([hidden])')].map(node => node.id), " +
        "name: localStorage.getItem('splitpage-comment-author'), newTab: !document.querySelector('#newtab-page').hidden })");
      throw new Error("Desktop Join screen: " + JSON.stringify(status), { cause: error });
    }
    const guestReplica = path.join(guest.userDataDir, "native-replicas", crypto.createHash("sha256").update(name).digest("hex"));
    record(tag + ": desktop joins the relay and saves encrypted membership",
      fs.existsSync(path.join(guestReplica, "membership")) && !fs.readFileSync(path.join(guestReplica, "membership")).includes(link.hash.slice(1)));
    record(tag + ": shared media refuses a forged path", await evalPage(guestPage,
      `window.splitpageDesktop.sharedMedia(${JSON.stringify(name)}, 'open', [{name:${JSON.stringify(clip)},size:4}]).then(result => result.outcome === 'failed')`));
    await evalPage(guestPage, "document.querySelector('#rows button[data-action=gallery-link][data-key=\"f:take.mp4:4\"]').click()");
    await poll(guestPage, "document.querySelectorAll('[data-gact=media-locate]').length === 2");
    await evalPage(guestPage, "document.querySelector('[data-gact=media-folder]').click()");
    const clipOpen = '[data-gact=media-open][data-key="f:take.mp4:4"]';
    const clipLocate = '[data-gact=media-locate][data-key="f:take.mp4:4"]';
    await poll(guestPage, `(() => {
      const button = document.querySelector(${JSON.stringify(clipOpen)});
      if (!button || document.querySelectorAll('[data-gact=media-open]').length !== 2) return false;
      button.dataset.smokeOpened = 'true';
      button.click();
      const status = button.closest('[data-media-status]');
      status.replaceWith(status.cloneNode(true));
      return true;
    })()`);
    const openedClip = fs.realpathSync.native(clip);
    await poll(guestPage, `window.splitpageDesktop.__testShell('videoFileOpens', null).then(files => files.includes(${JSON.stringify(openedClip)}))`)
      .catch(async (e) => {
        const opened = await evalPage(guestPage, "window.splitpageDesktop.__testShell('videoFileOpens', null)").catch(() => null);
        throw new Error(e.message + "; expected " + JSON.stringify(openedClip) + ", the app opened " + JSON.stringify(opened));
      });
    // why: The shell records Open before the gallery refreshes, and the file must still exist during that refresh.
    // The gallery leaves unchanged buttons in place, so only a copied status shows that the refresh has run.
    const refreshedClipOpen = JSON.stringify(clipOpen + ":not([data-smoke-opened])");
    await poll(guestPage, `!!document.querySelector(${refreshedClipOpen})`);
    fs.renameSync(clip, path.join(mediaFolder, "moved.mp4"));
    await evalPage(guestPage, `document.querySelector(${refreshedClipOpen}).click()`);
    await poll(guestPage, "document.getElementById('toast-host').textContent.includes('This file is no longer where it was.')");
    await poll(guestPage, `document.querySelectorAll('[data-gact=media-open]').length === 1 &&
      document.querySelector(${JSON.stringify(clipLocate)})?.textContent === 'Locate…'`);
    await evalPage(guestPage, "document.querySelector('#gallery-close').click()");
    record(tag + ": the chosen folder relinks both files and a moved file falls back to Locate", true);
    record(tag + ": app-data export excludes the credential, shared catalogue and local copy", await evalPage(guestPage,
      `window.__appDataTest.build().then(bundle => {
        const exported = JSON.stringify(bundle);
        return !exported.includes(${JSON.stringify(link.hash.slice(1))}) && !exported.includes(${JSON.stringify(name)}) &&
          !exported.includes("Original narration") && !exported.includes("project media");
      })`));
    await evalPage(guestPage, "document.querySelector('#btn-file').click(); document.querySelector('[data-file-action=leave-shared-script]').click()");
    await poll(guestPage, "!!document.querySelector('#leave-script-modal [data-save-copy]')");
    await evalPage(guestPage, "document.querySelector('#leave-script-modal [data-save-copy]').click()");
    await poll(guestPage, "!document.querySelector('#leave-script-modal')");
    record(tag + ": Save a copy first writes the project and Leave erases the retained replica and membership",
      !fs.existsSync(guestReplica) && JSON.parse(fs.readFileSync(saved, "utf8")).title === "Sharing fixture");
    record(tag + ": exported script keeps the link identities and omits the project media folder",
      fs.readFileSync(saved, "utf8").includes("take.mp4") && !fs.readFileSync(saved, "utf8").includes("project media"));
    record(tag + ": Leave removes the script from Recent", await evalPage(guestPage,
      "window.splitpageDesktop.listRecents().then(entries => entries.every(entry => !entry.shared))"));
    await contains(second, "Original narration");
    await Promise.all([join(second, link), join(guest, link)]);
    await openPopover(guest.cdp);
    record(tag + ": a guest has no owner controls or promotion without setup", await evalPage(guest.cdp,
      `['reset','password','stop','promote'].every(name => document.querySelector('[data-sharing="' + name + '"]').hidden)`));
    await evalPage(guest.cdp, "Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value) { window.guestSharedCopy = value; } } })");
    await clickControl(guest.cdp, "copy");
    record(tag + ": a guest who can edit copies the same invite link the owner shared",
      await poll(guest.cdp, "window.guestSharedCopy") === link.href);
    await openPopover(cdp);
    await clickControl(cdp, "leave");
    const leaveHint = "#leave-script-modal .modal-hint";
    const leaveText = await poll(cdp, `document.querySelector(${JSON.stringify(leaveHint)})?.textContent`);
    const external = splitpageFixtureText("Changed outside Splitpage", [["Outside visual", "Outside edit"]]);
    fs.writeFileSync(fixture, external, "utf8");
    const beforeCancel = await dialogsSeen(cdp);
    await evalPage(cdp, "document.querySelector('#leave-script-modal [data-leave-script]').click()");
    await poll(cdp, "document.querySelector('#leave-script-modal [data-dialog-cancel]:not(:disabled)')");
    record(tag + ": cancelling Leave keeps the replica and the externally edited bytes",
      await dialogsSeen(cdp) > beforeCancel && fs.existsSync(replica) && fs.readFileSync(fixture, "utf8") === external);
    await evalPage(cdp, "document.querySelector('#leave-script-modal [data-dialog-cancel]').click()");
    await poll(cdp, "document.querySelector('#file-copy-banner:not([hidden])')");
    await evalPage(cdp, "[...document.querySelectorAll('#file-copy-banner button')].find(button => button.textContent === 'Overwrite the file').click()");
    await pollNode(() => fs.readFileSync(fixture, "utf8").includes("Written to the file copy"));
    await openPopover(cdp);
    await clickControl(cdp, "leave");
    await poll(cdp, "document.querySelector('#leave-script-modal [data-leave-script]')");
    await evalPage(cdp, "document.querySelector('#leave-script-modal [data-leave-script]').click()");
    await poll(cdp, "!document.getElementById('shared-pill')");
    await pollNode(() => !fs.existsSync(replica));
    // why: forget deletes the replica file before catalogue.forgot clears desktop-state.json (#2371)
    await pollNode(() => !JSON.parse(fs.readFileSync(path.join(app.userDataDir, "desktop-state.json"), "utf8")).sharedFileCopies?.length, 5000).catch(() => {});
    record(tag + ": owner Leave confirms the script stays shared and removes local credentials",
      leaveText.includes("stay shared") && leaveText.includes("give up its owner controls"));
    record(tag + ": Leave returns to the checked file with the ordinary document identity",
      await evalPage(cdp, "window.__splitpageFormats.state().docId") === sourceId &&
        JSON.parse(fs.readFileSync(fixture, "utf8")).docId === sourceId &&
        !JSON.parse(fs.readFileSync(path.join(app.userDataDir, "desktop-state.json"), "utf8")).sharedFileCopies?.length);
    await edit(second, "Continued guest editing");
    await contains(guest, "Continued guest editing");
    record(tag + ": the remaining guests can still edit and sync after the owner leaves", true);

    await join(app, link);
    await configure(second, address);
    await openPopover(second.cdp);
    await evalPage(second.cdp, "window.beforePromotion = document.querySelector('#rows .audio-cell .cell-editable')");
    await clickControl(second.cdp, "promote");
    await poll(second.cdp, `!${control("reset")}.hidden && ${connected}`);
    record(tag + ": promotion keeps the shared editor and leaves Copy link disabled with a reset hint", await evalPage(second.cdp,
      `window.beforePromotion === document.querySelector('#rows .audio-cell .cell-editable')
        && ${control("copy")}.disabled && !document.getElementById('shared-copy-hint').hidden`));
    await openPopover(cdp);
    await clickControl(cdp, "promote");
    await poll(cdp, `!${control("reset")}.hidden && ${connected}`);
    await clickControl(second.cdp, "password");
    await poll(second.cdp, "document.querySelector('#link-password-title')?.textContent === 'Require a password'");
    await evalPage(second.cdp, `document.querySelector('#link-password-modal input').value = ${JSON.stringify(password)};
      document.querySelector('#link-password-modal form').requestSubmit()`);
    await poll(second.cdp, "!document.querySelector('#link-password-modal')");
    const reenter = "#collab-access-reenter-password";
    await poll(guest.cdp, `!document.querySelector('#collab-access-banner').hidden && !document.querySelector('${reenter}').hidden`);
    await evalPage(guest.cdp, `document.querySelector('${reenter}').click()`);
    await poll(guest.cdp, "document.querySelector('#link-password-modal input:not(:disabled)')");
    await evalPage(guest.cdp, `document.querySelector('#link-password-modal input').value = ${JSON.stringify(password)};
      document.querySelector('#link-password-modal form').requestSubmit()`);
    await poll(guest.cdp, connected);
    record(tag + ": requiring a password on an existing link lets the guest reconnect without receiving a new link",
      await evalPage(guest.cdp, "document.querySelector('#collab-access-banner').hidden"));
    const savedGuestTab = await tabIdOfTarget(guest.cdp);
    const guestProfile = guest.userDataDir;
    await fireEval(guest.cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    if (!await waitForExit(guest.proc, 8000)) throw new Error("The guest could not quit before password rotation.");
    await teardown(guest, tag + " before guest reopen", { expectExitCode: 0 });
    await openPopover(second.cdp);
    await clickControl(second.cdp, "password");
    await poll(second.cdp, "document.querySelector('#link-password-title')?.textContent === 'Change password'");
    await evalPage(second.cdp, `document.querySelector('#link-password-modal input').value = ${JSON.stringify(rotatedPassword)};
      document.querySelector('#link-password-modal form').requestSubmit()`);
    await poll(second.cdp, "!document.querySelector('#link-password-modal')");
    guest = await launch({ label: "guest-password-reopen", userDataDir: guestProfile });
    if (await tabIdOfTarget(guest.cdp) !== savedGuestTab) {
      guest.cdp.close();
      guest.cdp = await connectTab(guest, savedGuestTab);
    }
    await poll(guest.cdp, `!document.querySelector('#collab-access-banner').hidden && !document.querySelector('${reenter}').hidden`);
    await evalPage(guest.cdp, `document.querySelector('${reenter}').click()`);
    await poll(guest.cdp, "document.querySelector('#link-password-modal input:not(:disabled)')");
    await evalPage(guest.cdp, `document.querySelector('#link-password-modal input').value = ${JSON.stringify(rotatedPassword)};
      document.querySelector('#link-password-modal form').requestSubmit()`);
    await poll(guest.cdp, connected);
    record(tag + ": the reopened guest tab re-enters with its stored link", await tabIdOfTarget(guest.cdp) === savedGuestTab);
    await openPopover(second.cdp);
    await poll(second.cdp, `${control("password")}.textContent === 'Change password…'`);
    await clickControl(second.cdp, "reset");
    await poll(guest.cdp, "!document.getElementById('collab-access-banner').hidden");
    record(tag + ": the reset banner asks for a new link", await evalPage(guest.cdp, `document.querySelector('${reenter}').hidden`));
    await poll(second.cdp, `!${control("copy")}.disabled`);
    await evalPage(second.cdp, "Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { async writeText(value) { window.lastSharedCopy = value; } } })");
    await clickControl(second.cdp, "copy");
    const secondLink = new URL(await poll(second.cdp, "window.lastSharedCopy"));
    record(tag + ": reset restores Copy link and disconnects guests", secondLink.hash !== link.hash);
    await edit(app, "First owner after reset");
    await contains(second, "First owner after reset");
    await edit(second, "Second owner after reset");
    await contains(app, "Second owner after reset");
    record(tag + ": both owners still edit and sync after reset", true);

    await second.cdp.send("Network.enable");
    await second.cdp.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    const socketsClosed = relayMessage(message => message === "sockets-closed");
    relay.send("close-sockets");
    await socketsClosed;
    await poll(second.cdp, `${control("stop")}.disabled && !document.getElementById('shared-stop-hint').hidden`);
    record(tag + ": offline Stop sharing is unavailable and explains why", await evalPage(second.cdp,
      "document.getElementById('shared-stop-hint').textContent.includes('Connect to the relay')"));
    await second.cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await poll(second.cdp, connected);
    const stopText = await confirm(second.cdp, "stop", true);
    await poll(second.cdp, "!document.getElementById('shared-pill')");
    await contains(second, "Second owner after reset");
    await poll(cdp, "!document.getElementById('collab-access-banner').hidden");
    record(tag + ": Stop sharing confirms the effect and keeps an unsaved local script while the other owner loses access",
      stopText.includes("everyone") && stopText.includes("stay on this device")
        && await poll(second.cdp, "document.getElementById('btn-save').dataset.dirty === 'true'"));
    await shareCurrent(second.cdp);
    record(tag + ": sharing an unsaved script creates no file copy record",
      !JSON.parse(fs.readFileSync(path.join(second.userDataDir, "desktop-state.json"), "utf8")).sharedFileCopies?.length);
    await evalPage(second.cdp, "document.querySelector('[data-share=close]').click()");
    await poll(second.cdp, connected);
    await openPopover(second.cdp);
    await confirm(second.cdp, "stop", true);
    await poll(second.cdp, "!document.getElementById('shared-pill')");
    await evalPage(second.cdp, "window.__desktopTest.runMenuCommand('save')", { awaitPromise: false });
    await pollNode(() => fs.existsSync(stoppedPath));
    await poll(second.cdp, "document.getElementById('btn-save').dataset.dirty === 'false'");
    const tabId = await evalPage(second.cdp, "window.splitpageDesktop.tabId");
    await pollNode(() => !readDraftDirs(second.userDataDir)[tabId]?.current);
    const ordinaryId = JSON.parse(fs.readFileSync(stoppedPath, "utf8")).docId;
    const stopLink = await shareCurrent(second.cdp);
    const stopName = "desktop-smoke/" + stopLink.searchParams.get("join");
    const stopReplica = path.join(second.userDataDir, "native-replicas", crypto.createHash("sha256").update(stopName).digest("hex"));
    await evalPage(second.cdp, "document.querySelector('[data-share=close]').click()");
    await poll(second.cdp, connected);
    await edit(second, "Written before Stop sharing");
    await openPopover(second.cdp);
    await confirm(second.cdp, "stop", true);
    await poll(second.cdp, "!document.getElementById('shared-pill')");
    await pollNode(() => !fs.existsSync(stopReplica));
    const stoppedFile = JSON.parse(fs.readFileSync(stoppedPath, "utf8"));
    record(tag + ": Stop sharing returns to the checked file and clears the file copy record",
      stoppedFile.docId === ordinaryId && stoppedFile.rows[0].audioText.includes("Written before Stop sharing")
      && await evalPage(second.cdp, "window.__splitpageFormats.state().docId") === ordinaryId
      && !JSON.parse(fs.readFileSync(path.join(second.userDataDir, "desktop-state.json"), "utf8")).sharedFileCopies?.length);
    await evalPage(second.cdp, "document.querySelector('#btn-file').click()");
    await evalPage(second.cdp, "document.querySelector('[data-file-action=share-script]').click()");
    await poll(second.cdp, "document.querySelector('[data-share=start]:not([hidden])')");
    await evalPage(second.cdp, `document.querySelector('#share-script-protected').click();
      document.querySelector('#share-script-password').value = ${JSON.stringify(password)}`);
    await evalPage(second.cdp, "document.querySelector('[data-share=start]').click()");
    await poll(second.cdp, "document.querySelector('[data-share=copy]:not([hidden])')", 40000);
    const crashLink = new URL(await evalPage(second.cdp, "document.querySelector('#share-script-link input').value"));
    const protectedLink = await fetch(address + "/api/scripts/" + crashLink.searchParams.get("join") + "/link", {
      method: "HEAD", headers: { Authorization: "Bearer " + crashLink.hash.slice(1) }
    });
    record(tag + ": a new shared link is protected as soon as the Share screen displays it",
      protectedLink.status === 428 && !crashLink.href.includes(password) &&
      await evalPage(second.cdp, "document.querySelector('#share-script-password').value === ''"));
    const crashName = "desktop-smoke/" + crashLink.searchParams.get("join");
    const crashReplica = path.join(second.userDataDir, "native-replicas", crypto.createHash("sha256").update(crashName).digest("hex"));
    if (!fs.existsSync(path.join(crashReplica, "membership"))) throw new Error("The replica has no retained membership before stopping.");
    await evalPage(second.cdp, "document.querySelector('[data-share=close]').click()");
    await poll(second.cdp, connected);
    await openPopover(second.cdp);
    const localState = path.join(second.userDataDir, "Local State");
    await pollNode(() => {
      const prefs = JSON.parse(fs.readFileSync(localState, "utf8"));
      return typeof prefs.os_crypt?.encrypted_key === "string" && prefs.os_crypt.encrypted_key.length > 0;
    }, 30000);
    const armed = relayMessage(message => message === "delete-reply-armed");
    relay.send("hold-delete-reply");
    await armed;
    const deleted = relayMessage(message => message?.kind === "held-delete-reply" && message.status === 204);
    await confirm(second.cdp, "stop", true);
    await deleted;
    const keptProfile = second.userDataDir;
    second.cdp.close();
    killPid(second.proc.pid);
    if (!await waitForExit(second.proc, 10000)) throw new Error("Could not stop the desktop with its retained copy.");
    if (!fs.existsSync(path.join(crashReplica, "membership"))) throw new Error("The interrupted stop removed the retained membership.");
    restarted = await launch({ label: "share-restart", userDataDir: keptProfile, dialogs: ["confirm"] });
    try {
      await poll(restarted.cdp, "!document.getElementById('collab-access-banner').hidden");
    } catch {
      const diagnostic = await evalPage(restarted.cdp, `(async () => ({
        referenceFound: !!await window.splitpageDesktop.sharedReference([]),
        pill: document.getElementById('shared-pill')?.getAttribute('aria-label'),
        notices: document.getElementById('toast-host')?.textContent
      }))()`);
      const errors = restarted.getStderr().split(/\r?\n/).filter(line => line.includes("Could not resume"));
      throw new Error("The retained copy did not reopen: " + JSON.stringify({ ...diagnostic, errors }));
    }
    await contains(restarted, "Second owner after reset");
    record(tag + ": restart after relay deletion reopens the retained work with Access removed", true);
  } finally {
    setup?.close();
    for (const client of [legacy, guest, app, restarted ?? second]) {
      if (!client) continue;
      await teardown(client, tag, { expectExitCode: 0 });
      rmrf(client.userDataDir);
    }
    const output = launched.map(client => client.getStdout() + client.getStderr()).join("\n");
    record(tag + ": logs never contain the management secret", !output.includes(secret));
    record(tag + ": logs never contain the link passwords", [password, rotatedPassword].every(value => !output.includes(value)));
    if (relay.connected) relay.send("stop", () => {});
    if (!await waitForExit(relay, 5000)) {
      relay.kill();
      await waitForExit(relay, 5000);
    }
    rmrf(data);
  }
}

function desktopHandoffLink(target, deployment, script) {
  const devBuild = target.kind === "dev" || path.basename(target.exe) === "Splitpage 4.1 Dev Build.exe";
  const scheme = devBuild ? "splitpage-dev" : "splitpage";
  return `${scheme}://open?deployment=${deployment}&script=${script}`;
}

async function sendDesktopHandoff(app, uri) {
  const second = await launchApp(app.target, { label: "handoff", userDataDir: app.userDataDir, fixtures: [uri], skipCdp: true });
  if (await waitForExit(second.proc, 15000)) return;
  killPid(second.proc.pid);
  throw new Error("The handoff process did not exit after forwarding its argument.");
}

const emptyDesktopJoin = `document.querySelector('#join-script-link-label:not([hidden]) input')?.value === '' &&
    document.querySelector('#join-script-modal [type=submit]')?.textContent === 'Check link' &&
    document.querySelector('#join-script-status')?.textContent === ''`;

async function resumeQueuedDesktopHandoffs(app, gate, second) {
  await pollNode(() => app.getStdout().includes("[splitpage-test] waiting before restore"));
  await sendDesktopHandoff(app, second);
  await pollNode(() => app.getStdout().includes("[splitpage-test] queued handoff before restore"));
  fs.writeFileSync(gate, "");
  app.browserWsUrl = (await waitForCdpReady(app.port, 30000)).webSocketDebuggerUrl;
  app.cdp = await connectTarget(await findPageTarget(app.port, 30000));
}

async function caseDesktopHandoffJoin(target) {
  const tag = target.name + " desktop handoff: manual join";
  if (!collaborationBuild(target).collabUi) return;
  const uri = desktopHandoffLink(target, "unknown-deployment", "unknown-script");
  const app = await launchApp(target, { label: "handoff-cold-start", fixtures: [uri] });
  try {
    await poll(app.cdp, emptyDesktopJoin);
    record(tag + ": a cold launch opens the empty ordinary Join dialog from the app page",
      await evalPage(app.cdp, "location.href.startsWith('splitpage://app/index.html?tab=')"));
    await evalPage(app.cdp, `document.querySelector('#join-script-modal [data-dialog-cancel]').click();
      window.__handoffFetches = 0;
      const originalFetch = window.fetch;
      window.fetch = (...args) => { ++window.__handoffFetches; return originalFetch(...args); };`);
    await sendDesktopHandoff(app, `${uri}#token`);
    record(tag + ": a fragment is refused without loading the URI or opening Join",
      await evalPage(app.cdp, "!document.getElementById('join-script-modal') && location.host === 'app'"));
    const otherScheme = uri.startsWith("splitpage-dev:") ? "splitpage" : "splitpage-dev";
    await sendDesktopHandoff(app, uri.replace(/^[^:]+/, otherScheme));
    record(tag + ": the other build's scheme never opens Join",
      await evalPage(app.cdp, "!document.getElementById('join-script-modal') && location.host === 'app'"));
    await sendDesktopHandoff(app, uri);
    await poll(app.cdp, emptyDesktopJoin);
    record(tag + ": a second launch opens Join without making an invitation request",
      await evalPage(app.cdp, "window.__handoffFetches === 0"));
    await evalPage(app.cdp, "document.querySelector('#join-script-modal [data-dialog-cancel]').click()");
  } finally {
    await teardown(app, tag);
    rmrf(app.userDataDir);
  }
}

async function caseQueuedUnknownHandoffs(target) {
  if (!collaborationBuild(target).collabUi) return;
  const tag = target.name + " desktop handoff: unknown startup queue";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-handoff-"));
  const gate = path.join(userDataDir, "resume-startup");
  const first = desktopHandoffLink(target, "unknown-deployment", "script-a");
  const second = desktopHandoffLink(target, "unknown-deployment", "script-b");
  let app;
  try {
    app = await launchApp(target, { label: "unknown-handoffs-queued", userDataDir, fixtures: [first], skipCdp: true,
      env: { SPLITPAGE_TEST_STARTUP_GATE: gate } });
    await resumeQueuedDesktopHandoffs(app, gate, second);
    await poll(app.cdp, emptyDesktopJoin);
    const { windows } = await shell(app.cdp, "listTargets", {});
    const win = windows[0];
    const twoTabs = windows.length === 1 && win.tabs.length === 2;
    record(tag + ": two unknown handoffs reserve two tabs", twoTabs);
    if (!twoTabs) return;
    for (const [index, tab] of win.tabs.entries()) {
      const cdp = await connectTab(app, tab.tabId);
      try {
        await poll(cdp, emptyDesktopJoin);
        record(tag + `: tab ${index + 1} opens an empty Join dialog`, true);
      } finally { cdp.close(); }
    }
    const after = await shell(app.cdp, "listTargets", {});
    record(tag + ": the second Join tab is active", after.windows[0]?.activeTabId === win.tabs[1].tabId);
  } finally {
    if (app) await teardown(app, tag, { expectExitCode: 0 });
    rmrf(userDataDir);
  }
}

async function caseQueuedDesktopHandoffs(target) {
  if (!collaborationBuild(target).testRelay) return;
  const tag = target.name + " desktop handoff: startup queue";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-handoff-"));
  const gate = path.join(userDataDir, "resume-startup");
  const deployment = "handoff-queue";
  const scripts = ["script-a", "script-b"].map(script => ({
    deployment, script, relayUrl: "ws://127.0.0.1:1/", title: script.toUpperCase(), at: Date.now()
  }));
  let app;
  try {
    app = await launchApp(target, { label: "handoff-seed", userDataDir });
    await waitForRows(app.cdp);
    const { openNativeSession } = await import("../../src/adapters/collab/native/session.ts");
    for (const { script, title, at } of scripts) {
      const document = { schema: 2, title, docId: "d" + newHexId(), rev: 0, rows: [{ id: "R", audioText: title, visualText: "" }],
        comments: [], people: [], productionTags: [], brollShots: [] };
      const cells = text => text ? [{ text, marks: {} }] : [];
      const session = openNativeSession({ kind: "document", document, conversion: { cells, creation: "seed", at: new Date(at).toISOString(), by: "writer" } },
        { actor: "writer", sanitize: text => typeof text === "string" ? text : "" });
      const bytes = Array.from(session.encodeState());
      session.close();
      const stored = await evalPage(app.cdp, `(async () => {
        const invoke = window.splitpageDesktop.nativeReplica;
        const name = ${JSON.stringify(`${deployment}/${script}`)};
        const opened = await invoke(['open', name]);
        if (opened.kind !== 'opened') return false;
        const { lease } = opened;
        try {
          return (await invoke(['join', name, lease, ${JSON.stringify(crypto.randomBytes(32).toString("base64url"))}])).kind === 'stored' &&
            (await invoke(['write', name, lease, 1, false, new Uint8Array(${JSON.stringify(bytes)})])).kind === 'stored';
        } finally { await invoke(['close', name, lease]); }
      })()`);
      if (!stored) throw new Error("The retained fixture could not be written.");
    }
    await teardown(app, tag + " fixture quit", { expectExitCode: 0 });
    app = undefined;
    writeDesktopStateFile(userDataDir, { version: 2, windows: [], recents: [], sharedScripts: scripts });
    const [first, second] = scripts.map(({ script }) => desktopHandoffLink(target, deployment, script));
    app = await launchApp(target, { label: "handoff-queued", userDataDir, fixtures: [first], skipCdp: true,
      env: { SPLITPAGE_TEST_STARTUP_GATE: gate } });
    await resumeQueuedDesktopHandoffs(app, gate, second);
    const win = await pollNode(async () => {
      const state = await shell(app.cdp, "listTargets", {});
      return state.windows.find(window => scripts.every(script => window.tabs.some(tab => tab.title === script.title)));
    });
    const opened = win.tabs.filter(tab => scripts.some(script => script.title === tab.title));
    record(tag + ": cold and forwarded handoffs reopen both retained scripts in arrival order",
      opened.map(tab => tab.title).join(",") === scripts.map(script => script.title).join(","));
    record(tag + ": the last handoff is active", win.activeTabId === opened[1]?.tabId);
  } finally {
    if (app) await teardown(app, tag, { expectExitCode: 0 });
    rmrf(userDataDir);
  }
}

async function caseSharedTabRestore(target, fixturesDir) {
  const tag = target.name + " sharing a script: tab restore";
  if (!collaborationBuild(target).testRelay) return;
  const fixture = writeFixture(fixturesDir, "share-original.splitpage", "Sharing fixture", [["Original visual", "Original narration"]]);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-share-relay-"));
  const secret = crypto.randomBytes(32).toString("base64url");
  const { relay, started } = forkTestRelay({
    SPLITPAGE_DATA_DIR: data, SPLITPAGE_PORT: "0", SPLITPAGE_ALLOWED_ORIGINS: "splitpage://app",
    SPLITPAGE_DEPLOYMENT_ID: "desktop-smoke", SPLITPAGE_MANAGEMENT_SECRET: secret
  });
  let app, setup, standalone;
  let ownerProfile;
  const launched = [];
  const launch = async options => { const client = await launchApp(target, options); launched.push(client); return client; };
  const openSource = `(async () => {
    const file = (await window.splitpageDesktop.listRecents()).find(entry => !entry.shared && entry.name === 'share-original.splitpage');
    return window.splitpageDesktop.routeOpen({ kind: 'file', fileId: file.fileId });
  })()`;
  const openSharedRecent = `(async () => {
    const recent = (await window.splitpageDesktop.listRecents()).find(entry => entry.shared);
    return window.splitpageDesktop.routeOpen({ kind: 'shared', fileId: recent.fileId });
  })()`;
  try {
    const port = await started;
    if (typeof port !== "number") throw new Error("The test relay did not report its port.");
    const address = "http://127.0.0.1:" + port;
    app = await launch({ label: "share-script", fixtures: [fixture] });
    ownerProfile = app.userDataDir;
    let { cdp } = app;
    await waitForRows(cdp);
    await poll(cdp, "window.__splitpageFormats.state().title === 'Sharing fixture'");
    await evalPage(cdp, "document.querySelector('#btn-file').click()");
    await evalPage(cdp, "document.querySelector('[data-file-action=share-script]').click()");
    await poll(cdp, "document.querySelector('#share-script-status')?.textContent === 'Sharing needs a relay.'");
    await evalPage(cdp, "document.querySelector('[data-share=settings]').click()");
    await poll(cdp, "document.getElementById('settings-relay-setup') === document.activeElement");
    record(tag + ": setup guidance opens Collaboration settings", true);
    await evalPage(cdp, "document.getElementById('settings-relay-setup').click()");
    setup = await connectTarget(await pollNode(async () => {
      const { body } = await fetchJson("http://127.0.0.1:" + app.port + "/json");
      return body.find(item => item.url === "splitpage://relay-setup/index.html" && item.webSocketDebuggerUrl);
    }));
    await poll(setup, "document.querySelector('#relay-secret')?.type === 'password'");
    try {
      await evalPage(setup, `document.querySelector('#relay-address').value = ${JSON.stringify(address)};
        document.querySelector('#relay-secret').value = ${JSON.stringify(secret)};
        document.querySelector('form').requestSubmit(); true`);
    } catch { }
    await poll(cdp, "document.querySelector('#settings-collaboration-address')?.textContent.startsWith('Relay configured')");
    await evalPage(cdp, "document.querySelector('#settings-modal [data-settings-action=close]').click()");
    await poll(cdp, "document.getElementById('settings-modal').hidden");
    await evalPage(cdp, "document.querySelector('#btn-file').click(); document.querySelector('#menu-command').click()");
    await poll(cdp, "document.querySelector('#cmdk [data-cmd=share-script]')?.textContent.includes('Share this script')");
    record(tag + ": command menu offers Join a shared script", await evalPage(cdp,
      "document.querySelector('#cmdk [data-cmd=join-script]')?.textContent.includes('Join a shared script')"));
    await evalPage(cdp, "document.querySelector('#cmdk [data-cmd=share-script]').click()");
    await poll(cdp, "document.querySelector('[data-share=start]:not([hidden])')");
    await evalPage(cdp, "document.querySelector('[data-share=start]').click()");
    await poll(cdp, "document.querySelector('[data-share=copy]:not([hidden])')", 40_000);
    const link = new URL(await evalPage(cdp, "document.querySelector('#share-script-link input').value"));
    const name = "desktop-smoke/" + link.searchParams.get("join");
    const handoff = desktopHandoffLink(target, "desktop-smoke", link.searchParams.get("join"));
    const replica = path.join(ownerProfile, "native-replicas", crypto.createHash("sha256").update(name).digest("hex"));
    const membership = path.join(replica, "membership");
    const heldMembership = membership + ".test-held";
    await evalPage(cdp, "document.querySelector('[data-share=close]').click()");
    record(tag + ": a shared file tab reports its current reservation separately from its launch intent", await evalPage(cdp, `(async () =>
      window.splitpageDesktop.launchIntent.type === 'open-file' && (await window.splitpageDesktop.sharedReference([]))?.reserved === true)()`));

    let sharedTabId = await tabIdOfTarget(cdp);
    await evalPage(cdp, "document.getElementById('shared-pill').click()");
    record(tag + ": the desktop Shared popover hides the browser handoff",
      await evalPage(cdp, "document.querySelector('[data-sharing=desktop-handoff]')?.hidden === true"));
    await evalPage(cdp, "document.querySelector('#shared-popover [data-sharing=close]').click()");
    const standaloneId = await shell(cdp, "createTab", {});
    standalone = await connectTab(app, standaloneId);
    await waitForRows(standalone);
    await evalPage(standalone, "window.__onboarding.autoShowDecided()");
    await evalPage(standalone, "document.querySelector('#onboarding-modal:not([hidden]) [data-onboard-action=skip]')?.click(); document.querySelector('[data-newtab-action=dismiss]')?.click()");
    await sendDesktopHandoff(app, handoff);
    await pollNode(async () => (await shell(standalone, "listTargets", {})).windows.some(win =>
      win.activeTabId === sharedTabId && win.tabs.length === 2));
    record(tag + ": a handoff focuses the existing retained tab without opening another tab", true);
    await shell(standalone, "activateTab", { tabId: standaloneId });
    await evalPage(standalone, "document.querySelector('#btn-file').click(); document.querySelector('[data-submenu=recent]').click()");
    await poll(standalone, "document.querySelector('#menu-sub-recent button[data-shared] .recent-shared-badge')?.textContent === 'Shared'");
    record(tag + ": Open recent shows the Shared badge", true);
    await evalPage(standalone, "document.querySelector('#btn-file').click()");
    await evalPage(standalone, "document.querySelector('#onboarding-modal:not([hidden]) [data-onboard-action=skip]')?.click(); window.__newTab.open()");
    await poll(standalone, "document.querySelector('#newtab-recents-list button[data-shared]')?.textContent.includes('Shared')");
    await evalPage(standalone, "document.querySelector('#newtab-recents-list button[data-shared]').click()");
    await pollNode(async () => {
      const state = await shell(cdp, "listTargets", {});
      const win = state.windows.find(window => window.tabs.some(tab => tab.tabId === sharedTabId));
      return win?.activeTabId === sharedTabId && win.tabs.length === 2;
    });
    record(tag + ": New Tab Recent uses the Shared badge and focuses the existing tab", true);
    record(tag + ": opening the source file focuses the shared tab",
      (await evalPage(standalone, openSource)).where === "other-tab");
    const failedTabId = sharedTabId;
    fs.renameSync(membership, heldMembership);
    try {
      fs.mkdirSync(membership);
      await crashRenderer(cdp);
      await sleep(1000);
      cdp.close();
      cdp = app.cdp = await connectTab(app, failedTabId);
      await poll(cdp, "document.getElementById('toast-host')?.textContent.includes('Could not reopen the local shared script.')");
    } finally {
      if (fs.existsSync(membership)) fs.rmdirSync(membership);
      fs.renameSync(heldMembership, membership);
    }
    record(tag + ": a transient membership read failure keeps the file copy association",
      JSON.parse(fs.readFileSync(path.join(ownerProfile, "desktop-state.json"), "utf8")).sharedFileCopies?.some(copy => copy.absPath === fixture));
    const retried = await evalPage(standalone, openSharedRecent);
    const afterCrash = await shell(standalone, "listTargets", {});
    sharedTabId = afterCrash.windows.find(win => win.tabs.some(tab => tab.tabId === failedTabId)).activeTabId;
    if (retried.where !== "new-tab" || sharedTabId === failedTabId) throw new Error("Recent did not open a fresh tab after the renderer crash.");
    cdp.close();
    cdp = app.cdp = await connectTab(app, sharedTabId);
    await poll(cdp, "window.__sharedTest?.read().app?.title === 'Sharing fixture'");
    record(tag + ": Recent reopens the shared script in a fresh tab after renderer recovery fails", true);
    record(tag + ": opening the original file still focuses the reopened shared tab",
      (await evalPage(standalone, openSource)).where === "other-tab");

    const closedText = "Kept when closing the shared tab";
    await evalPage(cdp, "document.querySelector('#rows .row .audio-cell .cell-editable').focus()");
    await cdp.send("Input.insertText", { text: closedText });
    await shell(standalone, "closeTab", { tabId: sharedTabId });
    await pollNode(async () => {
      const state = await shell(standalone, "listTargets", {});
      return !state.windows.some(window => window.tabs.some(tab => tab.tabId === sharedTabId));
    });
    record(tag + ": closing the tab writes the current copy and keeps the local replica",
      fs.readFileSync(fixture, "utf8").includes(closedText) && fs.existsSync(path.join(replica, "membership")));
    cdp.close();
    const openedSource = await evalPage(standalone, openSource);
    const routed = await shell(standalone, "listTargets", {});
    const routedWindow = routed.windows.find(win => win.tabs.some(tab => tab.tabId === standaloneId));
    sharedTabId = routedWindow.activeTabId;
    cdp = app.cdp = await connectTab(app, sharedTabId);
    await poll(cdp, `window.__sharedTest.read().app?.rows[0]?.audioText.includes(${JSON.stringify(closedText)})`);
    record(tag + ": opening the source file after closing opens the retained shared script", openedSource.where === "new-tab");
    const closedId = sharedTabId;
    await shell(standalone, "closeTab", { tabId: closedId });
    await pollNode(async () => !(await shell(standalone, "listTargets", {})).windows.some(win => win.tabs.some(tab => tab.tabId === closedId)));
    cdp.close();
    await sendDesktopHandoff(app, handoff);
    sharedTabId = await pollNode(async () => {
      const win = (await shell(standalone, "listTargets", {})).windows.find(item => item.tabs.some(tab => tab.tabId === standaloneId));
      return win?.tabs.length === routedWindow.tabs.length && win.activeTabId !== standaloneId && win.activeTabId !== closedId && win.activeTabId;
    });
    cdp = app.cdp = await connectTab(app, sharedTabId);
    await poll(cdp, `window.__sharedTest.read().app?.rows[0]?.audioText.includes(${JSON.stringify(closedText)})`);
    record(tag + ": a handoff reopens the closed retained script with its local edits",
      await evalPage(cdp, "window.splitpageDesktop.launchIntent.type === 'open-shared' && !document.getElementById('join-script-modal')"));
    await shell(standalone, "activateTab", { tabId: standaloneId });
    standalone.close();
    standalone = undefined;
    await fireEval(cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    if (!await waitForExit(app.proc, 8000)) throw new Error("Quit did not finish: shared " + sharedTabId + ", standalone " + standaloneId + app.getStderr());
    await teardown(app, tag + " before online restore", { expectExitCode: 0 });
    app = await launch({ label: "shared-online-restart", userDataDir: ownerProfile, fixtures: [handoff] });
    if (await tabIdOfTarget(app.cdp) !== sharedTabId) {
      app.cdp.close();
      app.cdp = await connectTab(app, sharedTabId);
    }
    try {
      await poll(app.cdp, "window.__sharedTest?.read().app?.title === 'Sharing fixture'", 7000);
    } catch (error) {
      const renderer = await evalPage(app.cdp, "({ intent: window.splitpageDesktop.launchIntent.type, " +
        "title: window.__splitpageFormats?.state().title, notices: document.querySelector('#toast')?.textContent })");
      throw new Error("Shared restore did not open: " + JSON.stringify(renderer) + "\n" + app.getStderr(), { cause: error });
    }
    record(tag + ": online restart restores the same shared tab", await tabIdOfTarget(app.cdp) === sharedTabId);
    record(tag + ": the cold handoff makes the retained tab active",
      (await shell(app.cdp, "listTargets", {})).windows.some(win => win.activeTabId === sharedTabId));

    relay.send("stop", () => {});
    if (!await waitForExit(relay, 5000)) throw new Error("The test relay did not stop.");
    const changed = "Edited with the relay offline";
    await evalPage(app.cdp, `(() => {
      const cell = document.querySelector('#rows .row .audio-cell .cell-editable');
      cell.focus();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    })()`);
    await app.cdp.send("Input.insertText", { text: changed });
    await fireEval(app.cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    if (!await waitForExit(app.proc, 8000)) throw new Error("Offline quit did not finish: " + app.getStderr());
    await teardown(app, tag + " before offline restore", { expectExitCode: 0 });
    record(tag + ": quitting while offline brings the file copy up to date",
      fs.readFileSync(fixture, "utf8").includes(changed));
    app = await launch({ label: "shared-offline-restart", userDataDir: ownerProfile });
    if (await tabIdOfTarget(app.cdp) !== sharedTabId) {
      app.cdp.close();
      app.cdp = await connectTab(app, sharedTabId);
    }
    await poll(app.cdp, `window.__sharedTest?.read().app?.rows[0]?.audioText.includes(${JSON.stringify(changed)})`);
    record(tag + ": offline restart restores the tab and the edit made before quitting", await tabIdOfTarget(app.cdp) === sharedTabId);
    await fireEval(app.cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    if (!await waitForExit(app.proc, 8000)) throw new Error("Quit before testing a failed restore did not finish.");
    await teardown(app, tag + " before failed restore", { expectExitCode: 0 });
    const checkedCopy = fs.readFileSync(fixture);
    const external = splitpageFixtureText("Edited while closed", [["Outside visual", "Outside narration"]]);
    fs.writeFileSync(fixture, external, "utf8");
    app = await launch({ label: "shared-changed-file-restart", userDataDir: ownerProfile, dialogs: ["cancel", "confirm"] });
    if (await tabIdOfTarget(app.cdp) !== sharedTabId) {
      app.cdp.close();
      app.cdp = await connectTab(app, sharedTabId);
    }
    await poll(app.cdp, `window.__sharedTest?.read().app?.rows[0]?.audioText.includes(${JSON.stringify(changed)})`);
    const cancelled = await evalPage(app.cdp, openSource);
    record(tag + ": a file changed while closed asks before opening and Cancel keeps its bytes",
      cancelled.where === "cancelled" && await dialogsSeen(app.cdp) === 1 && fs.readFileSync(fixture, "utf8") === external);
    const confirmed = await evalPage(app.cdp, openSource);
    record(tag + ": confirming the changed file focuses the shared script without importing the external edit",
      confirmed.where === "already-open" && await dialogsSeen(app.cdp) === 2 && fs.readFileSync(fixture, "utf8") === external);
    fs.writeFileSync(fixture, checkedCopy);
    await teardown(app, tag + " before orphan recovery", { expectExitCode: 0 });
    fs.renameSync(membership, heldMembership);
    try {
      app = await launch({ label: "shared-failed-restart", userDataDir: ownerProfile, dialogs: [fixture] });
      if (await tabIdOfTarget(app.cdp) !== sharedTabId) {
        app.cdp.close();
        app.cdp = await connectTab(app, sharedTabId);
      }
      await poll(app.cdp, "document.getElementById('toast-host')?.textContent.includes('Could not reopen the local shared script.')");
    } finally { fs.renameSync(heldMembership, membership); }
    record(tag + ": a missing retained copy releases the source path",
      !JSON.parse(fs.readFileSync(path.join(ownerProfile, "desktop-state.json"), "utf8")).sharedFileCopies?.length);
    const reopened = await evalPage(app.cdp, openSharedRecent);
    if (reopened.where !== "new-tab") throw new Error("Recent did not open a fresh tab after the failed restore.");
    const listing = await shell(app.cdp, "listTargets", {});
    const newId = listing.windows.find(win => win.tabs.some(tab => tab.tabId === sharedTabId)).activeTabId;
    standalone = await connectTab(app, newId);
    await poll(standalone, `window.__sharedTest?.read().app?.rows[0]?.audioText.includes(${JSON.stringify(changed)})`);
    record(tag + ": Recent opens the script after a failed restore releases its routing slot", newId !== sharedTabId);
    await evalPage(app.cdp, "window.__desktopTest.runMenuCommand('open')", { awaitPromise: false });
    await poll(app.cdp, `window.__splitpageFormats?.state().rows[0]?.audioText.includes(${JSON.stringify(changed)})`);
    record(tag + ": the failed tab opens its former source as a standalone script", await evalPage(app.cdp, "!document.getElementById('shared-pill')"));
  } finally {
    standalone?.close();
    setup?.close();
    if (app) {
      await teardown(app, tag, { expectExitCode: 0 });
      record(tag + ": logs never contain the management secret",
        launched.every(client => !client.getStdout().includes(secret) && !client.getStderr().includes(secret)));
    }
    if (ownerProfile) rmrf(ownerProfile);
    if (relay.connected) relay.send("stop", () => {});
    if (!await waitForExit(relay, 5000)) {
      relay.kill();
      await waitForExit(relay, 5000);
    }
    rmrf(data);
  }
}

async function caseHistoryEditorRestoreRelaunch(target, fixturesDir) {
  const tag = target.name + " history: editor save, panel restore, quit and relaunch";
  const fixture = writeFixture(fixturesDir, "history-editor.splitpage", "History editor", [["Visual", "Original narration"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-history-editor-"));
  const edited = "Saved narration — durable history";
  let app = null;
  async function editNarration(cdp, text) {
    await typeOver(cdp, "document.querySelector('#rows .row .audio-cell .cell-editable')", text);
    await evalPage(cdp, "document.activeElement.blur()");
    await poll(cdp, "window.__splitpageFormats.state().rows[0].audioText.includes(" + JSON.stringify(text) + ")", 10000);
  }
  async function openHistory(cdp) {
    await evalPage(cdp, "document.getElementById('btn-file').click(); document.querySelector('#file-menu [data-file-action=history]').click(); true");
    return poll(cdp, "!document.getElementById('history-panel').hidden && document.querySelectorAll('#history-list [data-action=restore-snapshot]').length > 0", 10000);
  }
  async function restore(cdp, id) {
    await evalPage(cdp, "document.querySelector('#history-list [data-action=restore-snapshot][data-id=\"" + id + "\"]').click(); true");
    return poll(cdp, "document.getElementById('history-panel').hidden && window.__splitpageFormats.state().rows[0].audioText.includes(" + JSON.stringify(edited) + ")", 15000);
  }
  try {
    app = await launchApp(target, { label: "history-editor-first", fixtures: [fixture], userDataDir, dialogs: ["confirm"] });
    await waitForRows(app.cdp, 20000);
    await poll(app.cdp, "window.__splitpageFormats.state().title === 'History editor'", 10000);
    await editNarration(app.cdp, edited);
    await evalPage(app.cdp, "window.__splitpageFormats.save()");
    const saved = await pollNode(async () => {
      const state = JSON.parse(fs.readFileSync(fixture, "utf8"));
      return state.rows[0].audioText.includes(edited) ? state : null;
    }, 10000);
    const docId = saved.docId;
    record(tag + ": an edit through the cell input and Save reaches the real .splitpage file", !!docId && saved.rows[0].audioText.includes(edited));
    await evalPage(app.cdp, "(async function(){var next=JSON.parse(JSON.stringify(window.__splitpageFormats.state()));next.rows[0].audioText='<p>Replacement narration</p>';await window.__splitpageFormats.openFile(new File(['Temporary narration'],'replacement.txt'));await window.__splitpageFormats.openFile(new File([JSON.stringify(next)],'return.splitpage'));await window.__historyTest.idle();return true;})()");
    const listed = await historyCall(app.cdp, "historyList", [docId]);
    const snapshot = listed.entries.find((entry) => entry.label.includes("Before opening replacement.txt"));
    const snapshotId = snapshot && snapshot.id;
    record(tag + ": the renderer's pre-replacement snapshot is stored by the desktop backend", !!snapshotId && historyBucketOnDisk(userDataDir, docId).snapshots.some((entry) => entry.id === snapshotId), JSON.stringify(listed));
    record(tag + ": Version history lists the newly saved snapshot", await openHistory(app.cdp));
    record(tag + ": restoring its card gives back the saved narration", await restore(app.cdp, snapshotId));
    await evalPage(app.cdp, "window.__historyTest.idle()");
    await teardown(app, tag + " (first quit)", { expectExitCode: 0 });
    app = null;
    app = await launchApp(target, { label: "history-editor-reopen", fixtures: [fixture], userDataDir });
    await waitForRows(app.cdp, 20000);
    record(tag + ": reopening the disk fixture after quitting keeps its saved narration", await poll(app.cdp, "window.__splitpageFormats.state().rows[0].audioText.includes(" + JSON.stringify(edited) + ")", 10000));
    const again = await historyCall(app.cdp, "historyList", [docId]);
    record(tag + ": the same snapshot survives process exit on disk", again.entries.some((entry) => entry.id === snapshotId), JSON.stringify(again));
    await editNarration(app.cdp, "Later narration after relaunch");
    await evalPage(app.cdp, "window.__splitpageFormats.save()");
    await openHistory(app.cdp);
    record(tag + ": the persisted snapshot is still usable through its restore card", await restore(app.cdp, snapshotId));
    await evalPage(app.cdp, "window.__splitpageFormats.save()");
    record(tag + ": saving that restored version writes the expected narration to the original file", JSON.parse(fs.readFileSync(fixture, "utf8")).rows[0].audioText.includes(edited));
    await evalPage(app.cdp, "window.__historyTest.idle()");
  } finally {
    if (app) await teardown(app, tag + " (final quit)", { expectExitCode: 0 });
    rmrf(userDataDir);
  }
}

async function caseHistoryRoundTripAndRelaunch(target) {
  const tag = target.name + " history: put/list/get/copy/touch/Older put/usage + relaunch";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId();
  const docId2 = randDocId();
  let app = null;
  try {
    app = await launchApp(target, { label: "history-roundtrip", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const bodyA = JSON.stringify({ rows: [{ id: "r1" }], title: "First" });
    const metaA = historyMeta({ label: "First", title: "First" });
    const putA = await historyCall(cdp, "historyPut", [docId, metaA, bodyA]);
    record(tag + ": first put succeeds, not a duplicate, sizeBytes is the body's UTF-8 length",
      putA && putA.ok === true && putA.duplicate === false && putA.sizeBytes === Buffer.byteLength(bodyA, "utf8") &&
      putA.evicted === 0 && putA.overCap === false, JSON.stringify(putA));

    const putADup = await historyCall(cdp, "historyPut", [docId, metaA, bodyA]);
    record(tag + ": putting the same snapshot id again is idempotent (duplicate:true)",
      putADup && putADup.ok === true && putADup.duplicate === true, JSON.stringify(putADup));

    const bodyB = JSON.stringify({ rows: [{ id: "r1" }, { id: "r2" }], title: "Second" });
    const metaB = historyMeta({ label: "Second", title: "Second", atMs: metaA.atMs });
    const putB = await historyCall(cdp, "historyPut", [docId, metaB, bodyB]);
    record(tag + ": second put succeeds", putB && putB.ok === true, JSON.stringify(putB));

    const list1 = await historyCall(cdp, "historyList", [docId]);
    record(tag + ": list returns both snapshots, newest first",
      Array.isArray(list1.entries) && list1.entries.length === 2 &&
      list1.entries[0].id === metaB.id && list1.entries[1].id === metaA.id, JSON.stringify(list1));
    record(tag + ": a put stamped at/before the bucket's newest is bumped strictly after it (historyStampAfter)",
      list1.entries[0].atMs > list1.entries[1].atMs, JSON.stringify(list1.entries.map((e) => e.atMs)));
    record(tag + ": listed metas carry no document id and no sha (HISTORY-IPC's shape)",
      list1.entries.every((e) => !("docId" in e) && !("sha" in e)), JSON.stringify(list1.entries[0]));

    const importDocId = randDocId();
    const metaNew = historyMeta({ label: "New", title: "Import" });
    const metaOld = historyMeta({ label: "Old", title: "Import", atMs: metaNew.atMs - 60000 });
    await historyCall(cdp, "historyPut", [importDocId, metaNew, JSON.stringify({ rows: [], v: "new" })]);
    const putOld = await historyCall(cdp, "historyPut", [importDocId, metaOld, JSON.stringify({ rows: [], v: "old" }), { protect: [], imported: true }]);
    const listImport = await historyCall(cdp, "historyList", [importDocId]);
    record(tag + ": an {imported:true} put keeps its own older stamp and lists below the newer snapshot",
      putOld && putOld.ok === true && Array.isArray(listImport.entries) && listImport.entries.length === 2 &&
      listImport.entries[0].id === metaNew.id && listImport.entries[1].id === metaOld.id &&
      listImport.entries[1].atMs === metaOld.atMs, JSON.stringify(listImport.entries));

    const got = await historyCall(cdp, "historyGet", [{ docId }, metaA.id]);
    record(tag + ": get returns the body verbatim",
      !!got && got.stateJson === bodyA && got.meta.id === metaA.id && !("docId" in got.meta), JSON.stringify(got && got.meta));
    const missingGet = await historyCall(cdp, "historyGet", [{ docId }, randSnapId()]);
    record(tag + ": get of an unknown snapshot id returns null", missingGet === null, JSON.stringify(missingGet));

    const copy1 = await historyCall(cdp, "historyCopy", [docId, docId2]);
    record(tag + ": copy copies both snapshots into a fresh document",
      copy1 && copy1.ok === true && copy1.copied === 2, JSON.stringify(copy1));
    const copy2 = await historyCall(cdp, "historyCopy", [docId, docId2]);
    record(tag + ": a second copy is idempotent (0 copied, ids kept)",
      copy2 && copy2.ok === true && copy2.copied === 0, JSON.stringify(copy2));
    const list2 = await historyCall(cdp, "historyList", [docId2]);
    record(tag + ": the copy's target lists both snapshots too",
      Array.isArray(list2.entries) && list2.entries.length === 2, JSON.stringify(list2));

    await historyCall(cdp, "historyTouch", [docId, "Touched Title"]);
    const recAfterTouch = historyBucketOnDisk(userDataDir, docId);
    record(tag + ": touch updates the bucket's title in index.json",
      !!recAfterTouch && recAfterTouch.title === "Touched Title", JSON.stringify(recAfterTouch && recAfterTouch.title));
    const untouchedDocId = randDocId();
    await historyCall(cdp, "historyTouch", [untouchedDocId, "Should not exist"]);
    record(tag + ": touch never creates a record for a document with no history",
      historyBucketOnDisk(userDataDir, untouchedDocId) === null, "");

    const olderEntries = [
      { meta: historyMeta({ id: randSnapId("l"), label: "legacy1" }), stateJson: JSON.stringify({ rows: [] }) },
      { meta: historyMeta({ id: randSnapId("l"), label: "legacy2" }), stateJson: JSON.stringify({ rows: [] }) }
    ];
    const imp = [];
    for (const e of olderEntries) imp.push(await historyCall(cdp, "historyPut", [null, e.meta, e.stateJson, { older: true }]));
    record(tag + ": a put with {older:true} adds each entry into Older",
      imp.every((r) => r && r.ok === true && r.duplicate === false), JSON.stringify(imp));
    const impAgain = await historyCall(cdp, "historyPut", [null, olderEntries[0].meta, olderEntries[0].stateJson, { older: true }]);
    record(tag + ": …put-if-absent: the same Older entry again is a duplicate",
      impAgain && impAgain.ok === true && impAgain.duplicate === true, JSON.stringify(impAgain));
    const listOlder = await historyCall(cdp, "historyList", [null]);
    record(tag + ": list(null) reports the Older bucket",
      Array.isArray(listOlder.older) && listOlder.older.length === 2 && typeof listOlder.olderExpiresAt === "number",
      JSON.stringify(listOlder));

    const usage = listOlder.usage;
    record(tag + ": list's usage reports non-zero totalBytes, docCount>=2, not read-only",
      usage && usage.totalBytes > 0 && usage.docCount >= 2 && usage.readOnly === false &&
      usage.capBytes === 500 * 1024 * 1024 && usage.overCap === false, JSON.stringify(usage));
    const docs = await historyCall(cdp, "historyListDocs", []);
    const docRow = Array.isArray(docs) ? docs.find((d) => d.docId === docId) : null;
    record(tag + ": list-docs names both documents with title and lastOpenedAt, not Older",
      !!docRow && docRow.title === "Touched Title" && typeof docRow.lastOpenedAt === "number" &&
      docs.some((d) => d.docId === docId2) && !docs.some((d) => d.docId === "_older"), JSON.stringify(docs));

    const formatText = fs.readFileSync(path.join(historyDirOnDisk(userDataDir), "FORMAT"), "utf8").trim();
    record(tag + ": FORMAT is \"2\" on disk", formatText === "2", formatText);
    const idxOnDisk = readHistoryIndexOnDisk(userDataDir);
    const recA = idxOnDisk && idxOnDisk.buckets && idxOnDisk.buckets[docId];
    const shaA = historyShaHex(bodyA), shaB = historyShaHex(bodyB);
    record(tag + ": index.json has the documented shape, snapshots oldest first, each naming its body's sha",
      !!recA && idxOnDisk.formatVersion === 2 && Array.isArray(idxOnDisk.trash) &&
      recA.snapshots.length === 2 && recA.snapshots[0].id === metaA.id && recA.snapshots[1].id === metaB.id &&
      recA.snapshots[0].sha === shaA && recA.snapshots[1].sha === shaB && !("docId" in recA.snapshots[0]),
      JSON.stringify(idxOnDisk));
    let bodyOnDisk = null;
    try { bodyOnDisk = fs.readFileSync(historyBodyPathOnDisk(userDataDir, shaA), "utf8"); } catch { }
    record(tag + ": the body is stored verbatim under bodies/sha256/<aa>/<sha>", bodyOnDisk === bodyA, String(bodyOnDisk).slice(0, 80));
    const recCopy = idxOnDisk && idxOnDisk.buckets && idxOnDisk.buckets[docId2];
    record(tag + ": a copy is index-only — its entries name the same bodies",
      !!recCopy && JSON.stringify(recCopy.snapshots.map((s) => s.sha).sort()) === JSON.stringify([shaA, shaB].sort()),
      JSON.stringify(recCopy));
    record(tag + ": the index is kept in two generations (index.prev.json beside index.json)",
      !!readHistoryIndexOnDisk(userDataDir, "index.prev.json"), "");

    await teardown(app, tag + " (pre-relaunch)");
    app = null;
    const app2 = await launchApp(target, { label: "history-roundtrip-relaunch", userDataDir });
    try {
      await waitForRows(app2.cdp, 20000);
      const listAfterRelaunch = await historyCall(app2.cdp, "historyList", [docId]);
      record(tag + ": after a relaunch, both snapshots are still listed",
        Array.isArray(listAfterRelaunch.entries) && listAfterRelaunch.entries.length === 2, JSON.stringify(listAfterRelaunch));
      const gotAfterRelaunch = await historyCall(app2.cdp, "historyGet", [{ docId }, metaA.id]);
      record(tag + ": after a relaunch, get still returns the body verbatim",
        !!gotAfterRelaunch && gotAfterRelaunch.stateJson === bodyA, "");
      const olderAfterRelaunch = await historyCall(app2.cdp, "historyList", [null]);
      record(tag + ": after a relaunch, the Older bucket and its expiry are unchanged",
        olderAfterRelaunch.older.length === 2 && olderAfterRelaunch.olderExpiresAt === listOlder.olderExpiresAt,
        JSON.stringify(olderAfterRelaunch));
    } finally {
      await teardown(app2, tag + " (post-relaunch)");
      rmrf(app2.userDataDir);
    }
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function waitForQuietFile(file, quietMs, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null, since = Date.now();
  while (Date.now() < deadline) {
    let cur = null;
    try { cur = fs.readFileSync(file); } catch { }
    if (cur && last && cur.equals(last)) {
      if (Date.now() - since >= quietMs) return cur;
    } else {
      last = cur;
      since = Date.now();
    }
    await sleep(100);
  }
  return last;
}

async function caseHistoryIdValidation(target) {
  const tag = target.name + " history: id validation — nothing outside history/, desktop-state.json untouched";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "history-id-validation", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const goodDocId = randDocId();
    const goodMeta = historyMeta({ label: "control" });
    const putGood = await historyCall(cdp, "historyPut", [goodDocId, goodMeta, "{}"]);
    record(tag + ": positive control — a valid docId/meta put succeeds", putGood && putGood.ok === true, JSON.stringify(putGood));
    const getGoodRejects = await historyCallRejects(cdp, "historyGet", [{ docId: goodDocId }, goodMeta.id]);
    record(tag + ": positive control — get of that real snapshot does not reject", getGoodRejects === false, "");
    const olderMeta = historyMeta({ label: "older control" });
    const putOlderGood = await historyCall(cdp, "historyPut", [null, olderMeta, "{}", { older: true }]);
    record(tag + ": positive control — a put into Older with (null, …, {older:true}) succeeds",
      putOlderGood && putOlderGood.ok === true, JSON.stringify(putOlderGood));

    const stateFile = path.join(userDataDir, "desktop-state.json");
    const stateBefore = await waitForQuietFile(stateFile, 1000, 10000);
    const topLevelBefore = fs.readdirSync(userDataDir).sort();

    const badDocIds = ["../x", "..", "a/b", "a\\b", "CON", goodDocId.toUpperCase(),
      "d" + "a".repeat(31), "d" + "a".repeat(33), 42, null, "_older", ""];
    for (const bad of badDocIds) {
      const rejected = await historyCallRejects(cdp, "historyPut", [bad, historyMeta(), "{}"]);
      record(tag + ": historyPut(" + JSON.stringify(bad) + ", …) rejects", rejected, "");
    }
    for (const bad of badDocIds) {
      if (bad === null) continue;
      const rejected = await historyCallRejects(cdp, "historyList", [bad]);
      record(tag + ": historyList(" + JSON.stringify(bad) + ") rejects", rejected, "");
    }

    const badSnapIds = ["AB-uppercase", "-leadingdash", "a b", "a/b", "..", "", "x".repeat(65), null, 42];
    for (const bad of badSnapIds) {
      const rejected = await historyCallRejects(cdp, "historyGet", [{ docId: goodDocId }, bad]);
      record(tag + ": historyGet with snapshot id " + JSON.stringify(bad) + " rejects", rejected, "");
    }

    const olderBypassRejects = await historyCallRejects(cdp, "historyGet", [{ docId: "_older" }, goodMeta.id]);
    record(tag + ": historyGet with docId '_older' (bypassing the older:true query) rejects", olderBypassRejects, "");

    for (const [label, args] of [
      ["'_older' with {older:true}", ["_older", historyMeta(), "{}", { older: true }]],
      ["a real docId with {older:true}", [goodDocId, historyMeta(), "{}", { older: true }]],
      ["null with {older:'true'}", [null, historyMeta(), "{}", { older: "true" }]],
      ["null with {older:1}", [null, historyMeta(), "{}", { older: 1 }]]
    ]) {
      const rejected = await historyCallRejects(cdp, "historyPut", args);
      record(tag + ": historyPut(" + label + ", …) rejects", rejected, "");
    }
    const olderAfterRejects = await historyCall(cdp, "historyList", [null]);
    record(tag + ": …and Older still holds only the positive control",
      olderAfterRejects.older.length === 1 && olderAfterRejects.older[0].id === olderMeta.id, JSON.stringify(olderAfterRejects.older));

    const stateAfter = fs.existsSync(stateFile) ? fs.readFileSync(stateFile) : null;
    const topLevelAfter = fs.readdirSync(userDataDir).sort();
    record(tag + ": desktop-state.json is byte-identical after every rejected call",
      (stateBefore === null && stateAfter === null) || (!!stateBefore && !!stateAfter && stateBefore.equals(stateAfter)),
      "before=" + (stateBefore ? stateBefore.length : "null") + " after=" + (stateAfter ? stateAfter.length : "null"));
    record(tag + ": nothing new appears at the top of userData (no traversal escape out of history/)",
      JSON.stringify(topLevelBefore) === JSON.stringify(topLevelAfter),
      JSON.stringify(topLevelBefore) + " vs " + JSON.stringify(topLevelAfter));

    const historyEntries = [];
    const historyRoot = historyDirOnDisk(userDataDir);
    if (fs.existsSync(historyRoot)) {
      (function walk(dir) {
        for (const name of fs.readdirSync(dir)) {
          const p = path.join(dir, name);
          historyEntries.push(path.relative(historyRoot, p));
          if (fs.statSync(p).isDirectory()) walk(p);
        }
      })(historyRoot);
    }
    const suspicious = historyEntries.filter((e) => (/\.\.|CON|[A-Z]/.test(e)) && path.basename(e) !== "FORMAT");
    record(tag + ": history/ contains nothing named after a rejected id", suspicious.length === 0, JSON.stringify(historyEntries));
    const idx = readHistoryIndexOnDisk(userDataDir);
    record(tag + ": index.json names the control document and no bucket that is not a document id (or Older)",
      !!idx && !!idx.buckets[goodDocId] && Object.keys(idx.buckets).every((b) => /^d[0-9a-f]{32}$/.test(b) || b === "_older"),
      JSON.stringify(idx && Object.keys(idx.buckets)));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryKillAfterBody(target) {
  const tag = target.name + " history: exit-after-body fault — relaunch shows the prior generation, no error";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId();
  const metaA = historyMeta({ label: "prior", atMs: 1000 });
  const bodyA = JSON.stringify({ rows: [{ id: "r1" }], title: "Prior" });
  seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: metaA, body: bodyA }] });
  const meta = historyMeta({ label: "lost" });
  const body = JSON.stringify({ rows: [{ id: "r1" }, { id: "r2" }], title: "Lost" });
  let app = null;
  try {
    app = await launchApp(target, {
      label: "history-kill-after-body", userDataDir,
      env: { SPLITPAGE_TEST_HISTORY_FAULT: "exit-after-body" }
    });
    await waitForRows(app.cdp, 20000);

    await fireEval(app.cdp,
      "window.splitpageDesktop.historyPut(" + JSON.stringify(docId) + "," + JSON.stringify(meta) + "," + JSON.stringify(body) + ")",
      { awaitPromise: false });

    const exited = await waitForExit(app.proc, 20000);
    record(tag + ": the process actually exits (the fault fired)", exited);
    await teardown(app, tag + " (post-crash)", IS_WINDOWS ? { expectExitCode: 1 } : { expectSignal: "SIGKILL" });
    app = null;

    const sha = historyShaHex(body);
    record(tag + ": the snapshot body reached disk before the kill", fs.existsSync(historyBodyPathOnDisk(userDataDir, sha)), sha);
    const recBefore = historyBucketOnDisk(userDataDir, docId);
    record(tag + ": …but index.json is still the prior generation (A only, the new one unnamed)",
      !!recBefore && recBefore.snapshots.length === 1 && recBefore.snapshots[0].id === metaA.id, JSON.stringify(recBefore));

    const app2 = await launchApp(target, { label: "history-kill-after-body-relaunch", userDataDir });
    try {
      await waitForRows(app2.cdp, 20000);
      let list = null, listErr = "";
      try { list = await historyCall(app2.cdp, "historyList", [docId]); } catch (e) { listErr = String(e && e.message || e); }
      record(tag + ": the relaunch lists the prior generation — no error, no half-written entry",
        !!list && Array.isArray(list.entries) && list.entries.length === 1 && list.entries[0].id === metaA.id,
        listErr || JSON.stringify(list));
      const gotA = await historyCall(app2.cdp, "historyGet", [{ docId }, metaA.id]);
      record(tag + ": the prior snapshot's body reads back verbatim", !!gotA && gotA.stateJson === bodyA, "");
      const corrupt = fs.readdirSync(historyDirOnDisk(userDataDir)).filter((n) => n.includes(".corrupt-"));
      record(tag + ": no index generation was set aside as corrupt", corrupt.length === 0, JSON.stringify(corrupt));
      const again = await historyCall(app2.cdp, "historyPut", [docId, meta, body]);
      record(tag + ": the lost snapshot can be stored again", again && again.ok === true && again.duplicate === false, JSON.stringify(again));
      const list2 = await historyCall(app2.cdp, "historyList", [docId]);
      record(tag + ": …and is then listed newest first",
        list2.entries.length === 2 && list2.entries[0].id === meta.id, JSON.stringify(list2.entries.map((e) => e.id)));
    } finally {
      await teardown(app2, tag + " (post-relaunch)");
      rmrf(app2.userDataDir);
    }
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryDamagedEntries(target) {
  const tag = target.name + " history: damaged entries preserve intact versions";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId(), damagedDocId = randDocId();
  const meta = historyMeta({ label: "Intact version", atMs: 1000 });
  const body = JSON.stringify({ rows: [], title: "Intact version" });
  const index = seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta, body }] });
  const damaged = { id: "damaged", sha: index.buckets[docId].snapshots[0].sha, atMs: 1e100 };
  index.buckets[docId].snapshots.push(damaged, { id: "empty", sha: "", atMs: 1 });
  index.buckets[damagedDocId] = { title: "", lastOpenedAt: 1, snapshots: [damaged] };
  const indexPath = path.join(historyDirOnDisk(userDataDir), "index.json");
  const before = JSON.stringify(index);
  fs.writeFileSync(indexPath, before, "utf8");
  let app = null;
  try {
    app = await launchApp(target, { label: "history-damaged-entries", userDataDir });
    await waitForRows(app.cdp, 20000);
    const list = await historyCall(app.cdp, "historyList", [docId]);
    record(tag + ": intact version remains listed beside a damage count",
      list.entries.length === 1 && list.entries[0].id === meta.id && list.damaged === 2, JSON.stringify(list));
    const got = await historyCall(app.cdp, "historyGet", [{ docId }, meta.id]);
    record(tag + ": intact version remains readable", got && got.stateJson === body, "");
    const bad = await historyCall(app.cdp, "historyGet", [{ docId }, "damaged"]);
    const empty = await historyCall(app.cdp, "historyGet", [{ docId }, "empty"]);
    record(tag + ": damaged entries return null", bad === null && empty === null, JSON.stringify({ bad, empty }));
    const onlyBad = await historyCall(app.cdp, "historyList", [damagedDocId]);
    record(tag + ": damaged-only history reports damage", onlyBad.entries.length === 0 && onlyBad.damaged === 1, JSON.stringify(onlyBad));
    record(tag + ": reads leave the index bytes unchanged", fs.readFileSync(indexPath, "utf8") === before, "");
    const again = await historyCall(app.cdp, "historyGet", [{ docId }, meta.id]);
    record(tag + ": reads keep the shared body", again && again.stateJson === body, "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryDamagedExport(target) {
  const tag = target.name + " history: export keeps intact versions and images beside damage";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId();
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const imageSha = blobSha(bytes);
  const body = JSON.stringify({ docId, title: "Intact with image", rows: [{ id: "r1", imageRef: { sha256: imageSha, mime: "image/png", width: 1, height: 1 } }] });
  const index = seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: historyMeta({ id: "intact", atMs: 1000 }), body }] });
  index.buckets[docId].snapshots.push({ id: "damaged", atMs: 1e100, sha: historyShaHex(body) });
  const indexPath = path.join(historyDirOnDisk(userDataDir), "index.json");
  fs.writeFileSync(indexPath, JSON.stringify(index));
  let app = null;
  try {
    app = await launchApp(target, { label: "history-damaged-export", userDataDir });
    await waitForRows(app.cdp, 20000);
    const put = await blobCall(app.cdp, "blobPut", [JSON.stringify(imageSha), blobBytesExpr(bytes)]);
    record(tag + ": the image is stored through the real bridge", put?.ok === true, JSON.stringify(put));
    const before = fs.readFileSync(indexPath, "utf8");
    const bundle = await evalPage(app.cdp, "window.__appDataTest.build()");
    const doc = bundle.history.docs.find((d) => d.docId === docId);
    record(tag + ": the intact version exports despite a damaged timestamp",
      doc?.snapshots.length === 1 && doc.snapshots[0].stateJson === body && bundle.history.omittedSnapshots === 1, JSON.stringify(bundle.history));
    record(tag + ": its image bytes export from desktop storage",
      bundle.blobs[imageSha]?.b64 === bytes.toString("base64") && bundle.missingBlobs.length === 0, JSON.stringify(bundle.blobs));
    record(tag + ": export does not rewrite the damaged index", fs.readFileSync(indexPath, "utf8") === before, "");
    const otherBody = JSON.stringify({ docId, title: "Other intact", rows: [] });
    await historyCall(app.cdp, "historyPut", [docId, historyMeta({ id: "other", atMs: 2000 }), otherBody]);
    const rejectExport = () => evalPage(app.cdp, "window.__appDataTest.build().then(function(){return false;},function(e){return e.message === 'Export cancelled — history or image data could not be read. Nothing was downloaded.';})");
    const bodyPath = historyBodyPathOnDisk(userDataDir, historyShaHex(body));
    fs.renameSync(bodyPath, bodyPath + ".held");
    fs.mkdirSync(bodyPath);
    try {
      record(tag + ": a transient body read error cancels despite another intact version", await rejectExport(), "");
    } finally {
      fs.rmdirSync(bodyPath);
      fs.renameSync(bodyPath + ".held", bodyPath);
    }
    const imagePath = path.join(userDataDir, "blobs", "sha256", imageSha.slice(0, 2), imageSha);
    fs.renameSync(imagePath, imagePath + ".held");
    fs.mkdirSync(imagePath);
    await evalPage(app.cdp, "window.__blobsTest.forgetMemory()");
    try {
      record(tag + ": a transient image read error cancels instead of warning about absence", await rejectExport(), "");
    } finally {
      fs.rmdirSync(imagePath);
      fs.renameSync(imagePath + ".held", imagePath);
    }
    const recovered = await evalPage(app.cdp, "window.__appDataTest.build()");
    record(tag + ": retry exports both versions and exact image bytes after the files recover",
      recovered.history.docs.find((d) => d.docId === docId)?.snapshots.length === 2 && recovered.blobs[imageSha]?.b64 === bytes.toString("base64"), "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryOpaqueWrites(target) {
  const tag = target.name + " history: opaque entries survive writes and backup retention";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const retentionDoc = randDocId(), oldDoc = randDocId(), capDoc = randDocId(), nullDoc = randDocId(), payloadDoc = randDocId();
  const body = JSON.stringify({ rows: [], title: "Intact" });
  const opaqueBody = "opaque body must remain";
  const versions = () => Array.from({ length: 50 }, (_, i) => ({ meta: historyMeta({ id: "intact" + i, atMs: 1000 + i }), body }));
  const index = seedHistoryV2OnDisk(userDataDir, {
    [retentionDoc]: versions(),
    [oldDoc]: [...versions(), { meta: historyMeta({ id: "oldbad", atMs: 1 }), body: opaqueBody }],
    [capDoc]: [{ meta: historyMeta({ id: "target", atMs: 1000 }), body }],
    [nullDoc]: [{ meta: historyMeta({ id: "intact", atMs: 1000 }), body }],
    [payloadDoc]: [{ meta: historyMeta({ id: "seed", atMs: 1000 }), body }]
  });
  const future = { id: "future", atMs: 1e100, sha: historyShaHex(body), sizeBytes: 5 * 1024 * 1024 };
  index.buckets[retentionDoc].snapshots.push(future);
  index.buckets[capDoc].snapshots.push(future);
  index.buckets[nullDoc].snapshots.push(null);
  const opaque = index.buckets[oldDoc].snapshots.find((entry) => entry.id === "oldbad");
  opaque.label = { toString: null };
  const opaqueBytes = JSON.stringify(opaque);
  const payload = { raw: ["  unchanged  ", null], sha: historyShaHex(body) };
  index.buckets[payloadDoc].snapshots = payload;
  fs.writeFileSync(path.join(historyDirOnDisk(userDataDir), "index.json"), JSON.stringify(index));
  let app = null;
  try {
    app = await launchApp(target, { label: "history-opaque-writes", userDataDir, env: { SPLITPAGE_TEST_HISTORY_CAP_BYTES: String(5 * 1024 * 1024) } });
    await waitForRows(app.cdp, 20000);
    const call = (name, args) => historyCall(app.cdp, name, args);
    const put = await call("historyPut", [retentionDoc, historyMeta({ id: "retention-backup", atMs: 2000 }), body]);
    const listed = await call("historyList", [retentionDoc]);
    record(tag + ": fifty readable versions retain their allowance beside a damaged future entry",
      put.ok === true && put.evicted === 1 && listed.entries.length === 50 && listed.damaged === 1, JSON.stringify({ put, count: listed.entries.length }));
    record(tag + ": the new backup remains readable after trimming",
      (await call("historyGet", [{ docId: retentionDoc }, "retention-backup"]))?.stateJson === body, "");
    await call("historyPut", [oldDoc, historyMeta({ id: "prune-backup", atMs: 2000 }), body]);
    await call("historyTouch", [oldDoc, "Opened again"]);
    record(tag + ": pruning keeps opaque metadata byte for byte",
      JSON.stringify(historyBucketOnDisk(userDataDir, oldDoc).snapshots.find((entry) => entry?.id === "oldbad")) === opaqueBytes, "");
    record(tag + ": pruning keeps the opaque entry's body",
      fs.readFileSync(historyBodyPathOnDisk(userDataDir, historyShaHex(opaqueBody)), "utf8") === opaqueBody, "");
    const capPut = await call("historyPut", [capDoc, historyMeta({ id: "cap-backup", atMs: 2000 }), body, { protect: [{ docId: capDoc, id: "target" }] }]);
    record(tag + ": a cap-sized damaged future entry cannot consume a successful backup",
      capPut.ok === true && (await call("historyGet", [{ docId: capDoc }, "cap-backup"]))?.stateJson === body, JSON.stringify(capPut));
    record(tag + ": the protected restore target is retained",
      (await call("historyGet", [{ docId: capDoc }, "target"]))?.stateJson === body, "");
    const nullPut = await call("historyPut", [nullDoc, historyMeta({ id: "null-backup", atMs: 2000 }), body]);
    record(tag + ": null damage cannot block a new backup and remains opaque",
      nullPut.ok === true && historyBucketOnDisk(userDataDir, nullDoc).snapshots.includes(null) &&
        (await call("historyGet", [{ docId: nullDoc }, "null-backup"]))?.stateJson === body, JSON.stringify(nullPut));
    await call("historyTouch", [payloadDoc, "Opened"]);
    record(tag + ": touch quarantines the exact malformed payload",
      JSON.stringify(historyBucketOnDisk(userDataDir, payloadDoc).damagedSnapshots) === JSON.stringify(payload), "");
    const payloadPut = await call("historyPut", [payloadDoc, historyMeta({ id: "payload-backup", atMs: 2000 }), body]);
    await call("historyCopy", [retentionDoc, payloadDoc]);
    await call("historyTouch", [payloadDoc, "Opened after pruning"]);
    const payloadList = await call("historyList", [payloadDoc]);
    record(tag + ": save and prune keep the quarantined payload and its notice",
      payloadPut.ok === true && JSON.stringify(historyBucketOnDisk(userDataDir, payloadDoc).damagedSnapshots) === JSON.stringify(payload) && payloadList.damaged === 1, "");
    record(tag + ": a new backup remains readable alongside quarantine",
      (await call("historyGet", [{ docId: payloadDoc }, "payload-backup"]))?.stateJson === body, "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryTornIndex(target) {
  const tag = target.name + " history: torn index.json falls back to index.prev.json";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId();
  const metaA = historyMeta({ label: "v1", atMs: 1000 });
  const metaB = historyMeta({ label: "v2", atMs: 2000 });
  const bodyA = JSON.stringify({ rows: [], title: "v1" });
  const bodyB = JSON.stringify({ rows: [{ id: "r1" }], title: "v2" });
  seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: metaA, body: bodyA }] }, { file: "index.prev.json" });
  const newer = seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: metaA, body: bodyA }, { meta: metaB, body: bodyB }] });
  const text = JSON.stringify(newer);
  fs.writeFileSync(path.join(historyDirOnDisk(userDataDir), "index.json"), text.slice(0, Math.floor(text.length / 2)), "utf8");

  let app = null;
  try {
    app = await launchApp(target, { label: "history-torn-index", userDataDir });
    await waitForRows(app.cdp, 20000);

    const list = await historyCall(app.cdp, "historyList", [docId]);
    const ids = (list.entries || []).map((e) => e.id);
    record(tag + ": the previous generation is loaded (A only)",
      ids.length === 1 && ids[0] === metaA.id, JSON.stringify(list));
    const gotA = await historyCall(app.cdp, "historyGet", [{ docId }, metaA.id]);
    record(tag + ": its body reads back verbatim", !!gotA && gotA.stateJson === bodyA, "");
    const names = fs.readdirSync(historyDirOnDisk(userDataDir));
    record(tag + ": the torn index.json is kept as index.json.corrupt-<ts>",
      names.some((n) => /^index\.json\.corrupt-\d+/.test(n)), JSON.stringify(names));

    const metaC = historyMeta({ label: "v3" });
    const putC = await historyCall(app.cdp, "historyPut", [docId, metaC, JSON.stringify({ rows: [], title: "v3" })]);
    record(tag + ": the next put succeeds", putC && putC.ok === true, JSON.stringify(putC));
    const rec = historyBucketOnDisk(userDataDir, docId);
    record(tag + ": …and writes a valid index.json naming A and the new snapshot",
      !!rec && JSON.stringify(rec.snapshots.map((s) => s.id)) === JSON.stringify([metaA.id, metaC.id]), JSON.stringify(rec));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryCapEviction(target) {
  const tag = target.name + " history: cap-driven eviction + 50-per-document trim";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const CAP = 3000000;
  let app = null;
  try {
    app = await launchApp(target, {
      label: "history-cap-eviction", userDataDir,
      env: { SPLITPAGE_TEST_HISTORY_CAP_BYTES: String(CAP) }
    });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const trimDocId = randDocId();
    let firstSnapId = null, lastSnapId = null;
    for (let i = 0; i < 55; i++) {
      const m = historyMeta({ id: randSnapId("t"), label: "seq-" + i, atMs: 1000 + i });
      await historyCall(cdp, "historyPut", [trimDocId, m, "{}"]);
      if (i === 0) firstSnapId = m.id;
      if (i === 54) lastSnapId = m.id;
    }
    const trimList = await historyCall(cdp, "historyList", [trimDocId]);
    record(tag + ": 55 puts to one document trim to exactly HISTORY_PER_DOC (50)",
      Array.isArray(trimList.entries) && trimList.entries.length === 50,
      "count=" + (trimList.entries && trimList.entries.length));
    const trimIds = (trimList.entries || []).map((e) => e.id);
    record(tag + ": the oldest is evicted, the newest survives",
      trimIds.indexOf(firstSnapId) === -1 && trimIds.indexOf(lastSnapId) !== -1, "");

    const bigBody = (n) => JSON.stringify({ blob: "x".repeat(900000), n });
    const docOld = randDocId(), docNew = randDocId();
    const oldSnap1 = historyMeta({ id: randSnapId("o"), atMs: 10000 });
    const oldSnap2 = historyMeta({ id: randSnapId("o"), atMs: 10001 });
    await historyCall(cdp, "historyPut", [docOld, oldSnap1, bigBody(1)]);
    await historyCall(cdp, "historyPut", [docOld, oldSnap2, bigBody(2)]);
    const newSnap1 = historyMeta({ id: randSnapId("n"), atMs: 20000 });
    await historyCall(cdp, "historyPut", [docNew, newSnap1, bigBody(3)]);
    const newSnap2 = historyMeta({ id: randSnapId("n"), atMs: 20001 });
    const lastCapPut = await historyCall(cdp, "historyPut", [docNew, newSnap2, bigBody(4)]);

    const listOld = await historyCall(cdp, "historyList", [docOld]);
    const listNew = await historyCall(cdp, "historyList", [docNew]);
    const usage = listOld.usage || {};
    record(tag + ": list's usage stays at or under the TEST_MODE cap after eviction",
      usage.totalBytes <= CAP && usage.capBytes === CAP, "totalBytes=" + usage.totalBytes + " cap=" + usage.capBytes);
    record(tag + ": the put that crossed the cap reports it evicted something, and is no longer overCap",
      lastCapPut.evicted > 0 && lastCapPut.overCap === false, JSON.stringify(lastCapPut));

    record(tag + ": the document touched EARLIER (docOld) loses its oldest snapshot first, keeps its newest",
      listOld.entries.length === 1 && listOld.entries[0].id === oldSnap2.id, JSON.stringify(listOld));
    record(tag + ": the document touched LATER (docNew) keeps both of its snapshots",
      listNew.entries.length === 2, JSON.stringify(listNew));

    const evictedSha = historyShaHex(bigBody(1));
    const evictedPath = historyBodyPathOnDisk(userDataDir, evictedSha);
    const idx = readHistoryIndexOnDisk(userDataDir);
    record(tag + ": the evicted body waits in index.json's trash while index.prev.json still names it",
      !!idx && idx.trash.includes(evictedSha) && fs.existsSync(evictedPath), JSON.stringify(idx && idx.trash));
    const nextPut = await historyCall(cdp, "historyPut", [randDocId(), historyMeta(), "{}"]);
    record(tag + ": the next write succeeds", nextPut && nextPut.ok === true, JSON.stringify(nextPut));
    record(tag + ": …and the evicted body is gone from disk after it", !fs.existsSync(evictedPath), evictedPath);
    record(tag + ": the surviving snapshots' bodies are all still there",
      [2, 3, 4].every((n) => fs.existsSync(historyBodyPathOnDisk(userDataDir, historyShaHex(bigBody(n))))), "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryConcurrentPuts(target) {
  const tag = target.name + " history: concurrent puts + a copy are serialized correctly (one queue)";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));

  async function stressFrom(cdps, docId, copyToId, label) {
    const jobs = [];
    for (let i = 0; i < 70; i++) {
      const m = historyMeta({ id: randSnapId("c"), label: "c" + i, atMs: 100000 + i });
      jobs.push(historyCall(cdps[i % cdps.length], "historyPut", [docId, m, "{}"]));
    }
    jobs.push(historyCall(cdps[0], "historyCopy", [docId, copyToId]));

    const settled = await Promise.allSettled(jobs);
    const rejected = settled.filter((r) => r.status === "rejected");
    record(tag + " (" + label + "): none of the 70 concurrent puts + the concurrent copy reject",
      rejected.length === 0, JSON.stringify(rejected.map((r) => String(r.reason))));

    const list = await historyCall(cdps[0], "historyList", [docId]);
    const ids = (list.entries || []).map((e) => e.id);
    record(tag + " (" + label + "): the source document ends trimmed to exactly 50, no duplicates",
      ids.length === 50 && new Set(ids).size === 50, "count=" + ids.length);

    const copyResult = settled[settled.length - 1];
    const copyValue = copyResult.status === "fulfilled" ? copyResult.value : null;
    record(tag + " (" + label + "): the concurrent copy still reports ok with a sane copied count",
      !!copyValue && copyValue.ok === true && copyValue.copied >= 0 && copyValue.copied <= 70, JSON.stringify(copyValue));
    const listCopy = await historyCall(cdps[0], "historyList", [copyToId]);
    record(tag + " (" + label + "): the copy's target lists exactly what the copy itself reported (self-consistent)",
      Array.isArray(listCopy.entries) && listCopy.entries.length === (copyValue ? copyValue.copied : -1),
      "listed=" + (listCopy.entries && listCopy.entries.length) + " copied=" + (copyValue && copyValue.copied));
  }

  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "history-concurrent", userDataDir });
    await waitForRows(app.cdp, 20000);

    await stressFrom([app.cdp], randDocId(), randDocId(), "one tab");

    const tab2Id = await shell(app.cdp, "createTab", {});
    cdp2 = await connectTab(app, tab2Id);
    await waitForRows(cdp2, 20000);
    await stressFrom([app.cdp, cdp2], randDocId(), randDocId(), "two tabs");
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryLegacyMigration(target) {
  const tag = target.name + " history: legacy localStorage migration into Older (put-if-absent, expiresAt stable)";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "history-legacy-migration", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const legacy = JSON.stringify([
      { id: "legacy-a", at: new Date(1700000000000).toISOString(), label: "Legacy A", state: { rows: [{ id: "r1" }], title: "Legacy A" } },
      { id: "legacy-b", at: new Date(1700000001000).toISOString(), label: "Legacy B", state: { rows: [{ id: "r1" }], title: "Legacy B" } }
    ]);

    async function seedLegacyKeyAndReload() {
      await evalPage(cdp, "localStorage.setItem('splitpage-snapshots'," + JSON.stringify(legacy) + "); true");
      await evalPage(cdp, "location.reload()", { awaitPromise: false });
      await waitForRows(cdp, 20000);
      await poll(cdp, "localStorage.getItem('splitpage-snapshots') === null", 20000).catch(() => null);
      return pollNode(async () => {
        const list = await historyCall(cdp, "historyList", [null]);
        return Array.isArray(list.older) && list.older.length === 2 ? list : null;
      }, 20000).catch(() => null);
    }

    const list1 = await seedLegacyKeyAndReload();
    record(tag + ": the Older bucket has both legacy entries after migration", !!list1, JSON.stringify(list1));
    const olderIds = list1 ? (list1.older || []).map((e) => e.id).sort() : [];
    record(tag + ": the migrated entries carry kind:'legacy' and the original ids",
      !!list1 && list1.older.every((e) => e.kind === "legacy") && JSON.stringify(olderIds) === JSON.stringify(["legacy-a", "legacy-b"]),
      JSON.stringify(list1 && list1.older));
    const expiresAt1 = list1 && list1.olderExpiresAt;
    record(tag + ": Older has an expiresAt set, in the future (90-day TTL from the migration)",
      typeof expiresAt1 === "number" && expiresAt1 > Date.now(), String(expiresAt1));

    const list2 = await seedLegacyKeyAndReload();
    record(tag + ": a repeat migration stays at 2 (put-if-absent, no duplicates)", !!list2, JSON.stringify(list2));
    record(tag + ": expiresAt is unchanged by the repeat (the bucket was not re-created)",
      !!list2 && list2.olderExpiresAt === expiresAt1, "before=" + expiresAt1 + " after=" + (list2 && list2.olderExpiresAt));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryNewerFormatReadOnly(target) {
  const tag = target.name + " history: FORMAT ahead of ours goes read-only";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const docId = randDocId();
  const seedMeta = historyMeta({ label: "pre-existing" });
  const seedBody = JSON.stringify({ rows: [], title: "Pre-existing" });
  seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: seedMeta, body: seedBody }] }, { format: "3" });

  const dir = historyDirOnDisk(userDataDir);
  const bodyPath = historyBodyPathOnDisk(userDataDir, historyShaHex(seedBody));
  const mtimeBefore = fs.statSync(bodyPath).mtimeMs;
  const formatPath = path.join(dir, "FORMAT");
  const formatBytesBefore = fs.readFileSync(formatPath);
  const indexBytesBefore = fs.readFileSync(path.join(dir, "index.json"));

  let app = null;
  try {
    app = await launchApp(target, { label: "history-newer-format", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const list = await historyCall(cdp, "historyList", [docId]);
    record(tag + ": list still works read-only — the pre-existing snapshot is there",
      Array.isArray(list.entries) && list.entries.length === 1 && list.entries[0].id === seedMeta.id, JSON.stringify(list));
    const got = await historyCall(cdp, "historyGet", [{ docId }, seedMeta.id]);
    record(tag + ": get still works read-only", !!got && got.stateJson === seedBody, "");

    const put = await historyCall(cdp, "historyPut", [docId, historyMeta({ label: "should not land" }), "{}"]);
    record(tag + ": put on a newer-FORMAT folder refuses with code 'read-only'",
      put && put.ok === false && put.code === "read-only", JSON.stringify(put));

    record(tag + ": list's usage reports readOnly:true", !!list.usage && list.usage.readOnly === true, JSON.stringify(list.usage));
    const olderPut = await historyCall(cdp, "historyPut", [null, historyMeta({ label: "should not land either" }), "{}", { older: true }]);
    record(tag + ": a put into Older refuses with code 'read-only' too",
      olderPut && olderPut.ok === false && olderPut.code === "read-only", JSON.stringify(olderPut));
    record(tag + ": the pre-existing body's mtime is untouched", fs.statSync(bodyPath).mtimeMs === mtimeBefore, "");
    record(tag + ": index.json is byte-identical and no new generation was written",
      fs.readFileSync(path.join(dir, "index.json")).equals(indexBytesBefore) && !fs.existsSync(path.join(dir, "index.prev.json")), "");
    record(tag + ": FORMAT itself is never rewritten back down to our own version",
      fs.readFileSync(formatPath).equals(formatBytesBefore), "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryV1BackupRemoved(target) {
  const tag = target.name + " history: 3.0.0's v1-backup/ is deleted at launch";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const root = historyDirOnDisk(userDataDir);
  const docId = randDocId();
  const seedMeta = historyMeta({ label: "migrated by 3.0.0" });
  const seedBody = JSON.stringify({ rows: [{ id: "r1", text: "kept" }], title: "Kept" });
  seedHistoryV2OnDisk(userDataDir, { [docId]: [{ meta: seedMeta, body: seedBody }] });
  const idxSeed = readHistoryIndexOnDisk(userDataDir);
  idxSeed.migratedFrom = 1;
  fs.writeFileSync(path.join(root, "index.json"), JSON.stringify(idxSeed), "utf8");
  const backup = path.join(root, "v1-backup");
  seedHistoryV1Folders(backup);
  fs.mkdirSync(path.join(backup, "docs-1", "d-" + randDocId(), "deeper"), { recursive: true });
  const readOnlyFile = path.join(backup, "older", "s-readonly.snap");
  fs.writeFileSync(readOnlyFile, "splitpage-snapshot 1\n{}\n{}", "utf8");
  fs.chmodSync(readOnlyFile, 0o444);
  const backupFiles = Object.keys(historyTreeDigest(backup)).length;
  const bodiesBefore = JSON.stringify(historyTreeDigest(path.join(root, "bodies")));
  const bucketBefore = JSON.stringify(idxSeed.buckets[docId].snapshots);
  let app = null;
  try {
    app = await launchApp(target, { label: "history-v1-backup-removed", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const gone = await pollNode(async () => !fs.existsSync(backup), 20000).catch(() => false);
    record(tag + ": v1-backup/ (" + backupFiles + " files, nested, one read-only) is gone soon after launch",
      gone === true && backupFiles >= 7, JSON.stringify(fs.existsSync(root) ? fs.readdirSync(root) : null));
    record(tag + ": nothing else under history/ went with it — no docs/ or older/ appeared, bodies/ byte-for-byte",
      !fs.existsSync(path.join(root, "docs")) && !fs.existsSync(path.join(root, "older")) &&
      JSON.stringify(historyTreeDigest(path.join(root, "bodies"))) === bodiesBefore, JSON.stringify(fs.readdirSync(root)));
    const list = await historyCall(cdp, "historyList", [docId]);
    record(tag + ": the v2 history is intact — the snapshot is listed, and the list carries no 'migrating'",
      Array.isArray(list.entries) && list.entries.length === 1 && list.entries[0].id === seedMeta.id && !("migrating" in list),
      JSON.stringify(list));
    const got = await historyCall(cdp, "historyGet", [{ docId }, seedMeta.id]);
    record(tag + ": …and its body reads back verbatim", !!got && got.stateJson === seedBody, "");
    const put = await historyCall(cdp, "historyPut", [docId, historyMeta({ label: "after", atMs: seedMeta.atMs + 1 }), "{\"rows\":[]}"]);
    record(tag + ": a put succeeds", put && put.ok === true, JSON.stringify(put));
    const idx = readHistoryIndexOnDisk(userDataDir);
    record(tag + ": the new generation keeps the old snapshot as it was, and migratedFrom:1",
      !!idx && idx.migratedFrom === 1 && JSON.stringify(idx.buckets[docId].snapshots.slice(0, 1)) === bucketBefore &&
      idx.buckets[docId].snapshots.length === 2, JSON.stringify(idx && idx.buckets[docId]));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseHistoryV1RawTreeDormant(target) {
  const tag = target.name + " history: a raw v1 tree is left dormant, history starts fresh";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const root = historyDirOnDisk(userDataDir);
  writeHistoryFormatOnDisk(userDataDir, 1);
  const seed = seedHistoryV1Folders(root);
  const v1Before = historyV1Digest(root);
  const v1Files = Object.keys(JSON.parse(v1Before).docs).length + Object.keys(JSON.parse(v1Before).older).length;
  const body = JSON.stringify({ rows: [{ id: "r1", text: "new" }], title: "Alpha again" });
  const meta = historyMeta({ label: "first v2 snapshot" });
  let app = null;
  try {
    app = await launchApp(target, { label: "history-v1-dormant", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const empty = await historyCall(cdp, "historyList", [seed.docA]);
    record(tag + ": a v1 document lists nothing (not migrated) and the list answers normally",
      Array.isArray(empty.entries) && empty.entries.length === 0 && !("migrating" in empty) && !!empty.usage, JSON.stringify(empty));
    const put = await historyCall(cdp, "historyPut", [seed.docA, meta, body]);
    record(tag + ": a put succeeds", put && put.ok === true && put.duplicate === false, JSON.stringify(put));
    const list = await historyCall(cdp, "historyList", [seed.docA]);
    record(tag + ": …and is listed", list.entries.length === 1 && list.entries[0].id === meta.id, JSON.stringify(list.entries));
    const got = await historyCall(cdp, "historyGet", [{ docId: seed.docA }, meta.id]);
    record(tag + ": …and reads back verbatim", !!got && got.stateJson === body, "");
    const older = await historyCall(cdp, "historyList", [null]);
    record(tag + ": the Older bucket answers too (empty: v1's older/ is not read)",
      Array.isArray(older.older) && older.older.length === 0, JSON.stringify(older));
    await sleep(5000);
    record(tag + ": docs/ and older/ are byte-for-byte what they were (" + v1Files + " files, the torn index and the .tmp- file included)",
      historyV1Digest(root) === v1Before && v1Files >= 7, "");
    const idx = readHistoryIndexOnDisk(userDataDir);
    record(tag + ": a fresh index.json beside them — FORMAT \"2\", no migratedFrom",
      !!idx && idx.migratedFrom === undefined && Object.keys(idx.buckets).length === 1 &&
      fs.readFileSync(path.join(root, "FORMAT"), "utf8").trim() === "2", JSON.stringify(idx));

    await teardown(app, tag + " (pre-relaunch)");
    app = null;
    app = await launchApp(target, { label: "history-v1-dormant-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    const again = await historyCall(app.cdp, "historyList", [seed.docA]);
    record(tag + ": after a relaunch the v2 snapshot is still listed",
      again.entries.length === 1 && again.entries[0].id === meta.id, JSON.stringify(again.entries));
    await sleep(5000);
    record(tag + ": after a relaunch docs/ and older/ are still untouched", historyV1Digest(root) === v1Before, "");
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

function blobPngBytes(n) {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(n || 256)]);
}
function blobSha(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }
function blobBytesExpr(buf) { return "new Uint8Array(" + JSON.stringify([...buf]) + ")"; }

async function blobCall(cdp, method, argExprs) {
  return evalPage(cdp, "window.splitpageDesktop." + method + "(" + argExprs.join(",") + ")" +
    ".then(function (r) { return r && r.bytes ? { mime: r.mime, isU8: r.bytes instanceof Uint8Array, bytes: Array.from(r.bytes) } : r; })");
}
async function blobCallRejects(cdp, method, argExprs) {
  try { await blobCall(cdp, method, argExprs); return false; } catch { return true; }
}
function blobFilesOnDisk(userDataDir) {
  const root = path.join(userDataDir, "blobs");
  const out = [];
  (function walk(d) {
    let names;
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out.push(path.relative(root, p).split(path.sep).join("/"));
    }
  })(root);
  return out.sort();
}

async function caseBlobRoundTripAndRelaunch(target) {
  const tag = target.name + " blobs: put/get/missing over the bridge + relaunch (#82)";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const bytes = blobPngBytes(512);
  const sha = blobSha(bytes);
  const absent = blobSha(blobPngBytes(16));
  let app = null;
  try {
    app = await launchApp(target, { label: "blobs-roundtrip", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const bridgeHas = await evalPage(cdp, "['blobPut','blobGet','blobMissing'].every(function (k) { return typeof window.splitpageDesktop[k] === 'function'; })");
    record(tag + ": the bridge exposes blobPut, blobGet and blobMissing", bridgeHas === true, String(bridgeHas));

    const put1 = await blobCall(cdp, "blobPut", [JSON.stringify(sha), blobBytesExpr(bytes)]);
    record(tag + ": first put stores it", put1 && put1.ok === true && put1.stored === true, JSON.stringify(put1));
    const put2 = await blobCall(cdp, "blobPut", [JSON.stringify(sha), blobBytesExpr(bytes)]);
    record(tag + ": a second put of the same blob is a no-op (stored:false)", put2 && put2.ok === true && put2.stored === false, JSON.stringify(put2));

    const got = await blobCall(cdp, "blobGet", [JSON.stringify(sha)]);
    record(tag + ": get returns the bytes exactly, as a Uint8Array, with the sniffed mime",
      !!got && got.isU8 === true && got.mime === "image/png" && Buffer.from(got.bytes).equals(bytes),
      got ? JSON.stringify({ mime: got.mime, isU8: got.isU8, len: got.bytes.length }) : "null");
    const gotAbsent = await blobCall(cdp, "blobGet", [JSON.stringify(absent)]);
    record(tag + ": get of a sha never stored is null", gotAbsent === null, JSON.stringify(gotAbsent));

    const miss = await blobCall(cdp, "blobMissing", [JSON.stringify([sha, absent, absent])]);
    record(tag + ": missing() names only the absent sha, once", JSON.stringify(miss) === JSON.stringify([absent]), JSON.stringify(miss));

    const onDisk = blobFilesOnDisk(userDataDir);
    record(tag + ": on disk: FORMAT and sha256/<aa>/<sha>, nothing else",
      JSON.stringify(onDisk) === JSON.stringify(["FORMAT", "sha256/" + sha.slice(0, 2) + "/" + sha]), JSON.stringify(onDisk));
    record(tag + ": FORMAT is \"1\"", fs.readFileSync(path.join(userDataDir, "blobs", "FORMAT"), "utf8").trim() === "1", "");
    record(tag + ": the file is exactly the bytes",
      fs.readFileSync(path.join(userDataDir, "blobs", "sha256", sha.slice(0, 2), sha)).equals(bytes), "");
    const answers = JSON.stringify([put1, put2, miss]);
    record(tag + ": no answer names a path (invariant #28)",
      !answers.includes(userDataDir) && !answers.includes("blobs") && !answers.includes(path.sep + sha), answers);

    for (const bad of [sha.toUpperCase(), sha.slice(1), "../" + sha.slice(3), "..", path.join(userDataDir, "x"), ""]) {
      const r1 = await blobCallRejects(cdp, "blobGet", [JSON.stringify(bad)]);
      const r2 = await blobCallRejects(cdp, "blobPut", [JSON.stringify(bad), blobBytesExpr(bytes)]);
      record(tag + ": a bad sha " + JSON.stringify(bad.length > 40 ? bad.slice(0, 40) + "…" : bad) + " is refused by get and put", r1 && r2, "get=" + r1 + " put=" + r2);
    }
    const mismatch = await blobCall(cdp, "blobPut", [JSON.stringify(absent), blobBytesExpr(bytes)]);
    record(tag + ": a body that does not hash to its sha answers HASH_MISMATCH",
      mismatch && mismatch.ok === false && mismatch.code === "HASH_MISMATCH", JSON.stringify(mismatch));
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svgPut = await blobCall(cdp, "blobPut", [JSON.stringify(blobSha(svg)), blobBytesExpr(svg)]);
    record(tag + ": an SVG, even hashed right, answers NOT_AN_IMAGE",
      svgPut && svgPut.ok === false && svgPut.code === "NOT_AN_IMAGE", JSON.stringify(svgPut));
    const gifText = "GIF89a-but-a-string";
    const strPut = await blobCall(cdp, "blobPut", [JSON.stringify(blobSha(Buffer.from(gifText))), JSON.stringify(gifText)]);
    record(tag + ": a string body answers BAD_BYTES", strPut && strPut.ok === false && strPut.code === "BAD_BYTES", JSON.stringify(strPut));
    const tooMany = await blobCallRejects(cdp, "blobMissing", ["Array.from({length: 2001}, function () { return " + JSON.stringify(absent) + "; })"]);
    record(tag + ": missing() with more than 2000 shas rejects", tooMany, "");
    const notShas = await blobCallRejects(cdp, "blobMissing", [JSON.stringify([absent, "../escape"])]);
    record(tag + ": missing() with a non-sha entry rejects", notShas, "");
    const onDiskAfter = blobFilesOnDisk(userDataDir);
    record(tag + ": every refusal wrote nothing", JSON.stringify(onDiskAfter) === JSON.stringify(onDisk), JSON.stringify(onDiskAfter));

    await teardown(app, tag + " (pre-relaunch)");
    app = null;
    const strayTmp = path.join(userDataDir, "blobs", "sha256", absent.slice(0, 2), ".tmp-0123456789ab");
    fs.mkdirSync(path.dirname(strayTmp), { recursive: true });
    fs.writeFileSync(strayTmp, blobPngBytes(16));
    const app2 = await launchApp(target, { label: "blobs-roundtrip-relaunch", userDataDir });
    try {
      await waitForRows(app2.cdp, 20000);
      const again = await blobCall(app2.cdp, "blobGet", [JSON.stringify(sha)]);
      record(tag + ": after a relaunch, get returns the same bytes",
        !!again && again.mime === "image/png" && Buffer.from(again.bytes).equals(bytes), again ? String(again.bytes.length) : "null");
      const missAgain = await blobCall(app2.cdp, "blobMissing", [JSON.stringify([sha])]);
      record(tag + ": after a relaunch, missing() says it is held", JSON.stringify(missAgain) === "[]", JSON.stringify(missAgain));
      record(tag + ": the launch swept the stray .tmp- file", !fs.existsSync(strayTmp), strayTmp);
    } finally {
      await teardown(app2, tag + " (post-relaunch)");
    }
  } finally {
    if (app) await teardown(app, tag);
    rmrf(userDataDir);
  }
}

async function caseDraftCrashUntitled(target) {
  const tag = target.name + " draft crash-recovery: untitled document";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const saveDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-save-"));
  const savePath = path.join(saveDir, "case-n-untitled-saved.md");
  const marker = "MARKER-UNTITLED-" + Date.now();
  let appA = null, appB = null;
  try {
    appA = await launchApp(target, { label: "draft-untitled-crash-a", userDataDir });
    await waitForRows(appA.cdp, 20000);
    const tabId = await tabIdOfTarget(appA.cdp);

    await addMarkerRow(appA.cdp, marker);
    const write = await flushDraft(appA.cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));

    const dirs = readDraftDirs(userDataDir);
    record(tag + ": a draft folder for this tab exists on disk after the flush", !!dirs[tabId], JSON.stringify(Object.keys(dirs)));

    const session = readSession(userDataDir);
    record(tag + ": session.json still says 'running' (no clean exit yet)", !!session && session.state === "running", JSON.stringify(session));

    const crashed = await crashApp(appA);
    record(tag + ": crashApp actually kills the process", crashed === true);
    appA = null;

    appB = await launchApp(target, { label: "draft-untitled-crash-b", userDataDir, dialogs: [savePath] });
    await waitForRows(appB.cdp, 20000);
    const cdp = appB.cdp;

    const gotMarker = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the marker row is restored", !!gotMarker);

    const dirtyAfter = await isDirty(cdp);
    record(tag + ": the restored document is dirty", !!dirtyAfter);

    const toast = await toastContaining(cdp, "Restored your unsaved script", 15000);
    record(tag + ": a recovery toast names the restored, never-saved document", !!toast, String(toast));

    const onboardingHidden = await evalPage(cdp, "(function(){ var m = document.getElementById('onboarding-modal'); return !m || m.hidden === true; })()");
    record(tag + ": onboarding is not shown over a crash-recovered document", !!onboardingHidden);

    const dirsAfter = readDraftDirs(userDataDir);
    record(tag + ": the draft folder is KEPT (the document is still unsaved)", !!dirsAfter[tabId], JSON.stringify(Object.keys(dirsAfter)));

    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    const gone = await pollNode(async () => {
      const d = readDraftDirs(userDataDir);
      return !d[tabId] ? true : null;
    }, 5000).catch(() => false);
    record(tag + ": Save As removes the draft folder within ~3s (nothing left to protect once saved)",
      gone === true, JSON.stringify(Object.keys(readDraftDirs(userDataDir))));
  } finally {
    if (appA) await teardown(appA, tag + " (first launch)");
    if (appB) await teardown(appB, tag + " (second launch)");
    rmrf(userDataDir);
    rmrf(saveDir);
  }
}

async function caseDraftCrashWithImage(target) {
  const tag = target.name + " draft crash-recovery: a picture comes back from the blob folder";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const marker = "MARKER-IMAGE-" + Date.now();
  let appA = null, appB = null;
  try {
    appA = await launchApp(target, { label: "draft-image-crash-a", userDataDir });
    await waitForRows(appA.cdp, 20000);
    const tabId = await tabIdOfTarget(appA.cdp);

    await addMarkerRow(appA.cdp, marker);
    const dropExpr = "(function(){ var c = document.createElement('canvas'); c.width = 90; c.height = 60; var g = c.getContext('2d'); " +
      "g.fillStyle = '#c33'; g.fillRect(0, 0, 90, 60); g.fillStyle = '#39f'; g.fillRect(10, 10, 40, 25); " +
      "var u = c.toDataURL('image/png'); var bin = atob(u.slice(u.indexOf(',') + 1)); var b = new Uint8Array(bin.length); " +
      "for (var i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i); var dt = new DataTransfer(); " +
      "dt.items.add(new File([b], 'frame.png', { type: 'image/png' })); var media = document.querySelectorAll('#rows .visual-media'); " +
      "media[media.length - 1].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()";
    await evalPage(appA.cdp, dropExpr, { awaitPromise: false });
    const refExpr = "(function(){ var s = window.__splitpageFormats.state(); var r = s.rows[s.rows.length - 1]; " +
      "return r.imageRef && r.imageRef.sha256 ? r.imageRef.sha256 : null; })()";
    const sha = await poll(appA.cdp, refExpr, 10000).catch(() => null);
    record(tag + ": the dropped picture is an imageRef on the row", typeof sha === "string" && /^[0-9a-f]{64}$/.test(sha), String(sha));

    const write = await flushDraft(appA.cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));
    const blobPath = sha ? "sha256/" + sha.slice(0, 2) + "/" + sha : null;
    record(tag + ": the picture's bytes are in the blob folder", !!blobPath && blobFilesOnDisk(userDataDir).indexOf(blobPath) !== -1,
      JSON.stringify(blobFilesOnDisk(userDataDir)));
    const dirs = readDraftDirs(userDataDir);
    const draftText = dirs[tabId] && dirs[tabId].current ? fs.readFileSync(path.join(dirs[tabId].dir, "current.draft"), "utf8") : "";
    record(tag + ": the draft names the picture and carries no base64",
      !!sha && draftText.indexOf(sha) !== -1 && draftText.indexOf("data:image") === -1, "draft " + draftText.length + " bytes");

    const crashed = await crashApp(appA);
    record(tag + ": crashApp actually kills the process", crashed === true);
    appA = null;

    appB = await launchApp(target, { label: "draft-image-crash-b", userDataDir });
    await waitForRows(appB.cdp, 20000);
    const cdp = appB.cdp;
    const gotMarker = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the marker row is restored", !!gotMarker);
    const restoredRef = await evalPage(cdp, "(function(){ var s = window.__splitpageFormats.state(); " +
      "return s.rows.some(function(r){ return r.imageRef && r.imageRef.sha256 === " + JSON.stringify(sha) + "; }); })()");
    record(tag + ": the restored document still names the picture", restoredRef === true);
    const shown = await poll(cdp, "(function(){ var i = document.querySelector('#rows .visual-media img[data-blob=\"' + " + JSON.stringify(sha) + " + '\"]'); " +
      "return !!(i && (i.getAttribute('src') || '').indexOf('blob:') === 0 && i.complete && i.naturalWidth === 90); })()", 15000).catch(() => false);
    record(tag + ": the restored picture renders, read from the blob folder", shown === true);
  } finally {
    if (appA) await teardown(appA, tag + " (first launch)");
    if (appB) await teardown(appB, tag + " (second launch)", { expectForceKill: ENDS_DIRTY });
    rmrf(userDataDir);
  }
}

async function caseGalleryVideoFile(target) {
  const tag = target.name + " gallery: a dropped video file opens through main only (#135)";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-video-"));
  const clip = path.join(dir, "take one.mp4");
  const notes = path.join(dir, "notes.txt");
  const program = path.join(dir, "setup.exe");
  fs.writeFileSync(clip, Buffer.alloc(4096, 1));
  fs.writeFileSync(notes, "not a video");
  fs.writeFileSync(program, "MZ");
  let app = null;
  try {
    app = await launchApp(target, { label: "gallery-video-file" });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const bridgeHas = await evalPage(cdp, "typeof window.splitpageDesktop.grantVideoFile === 'function' && typeof window.splitpageDesktop.openVideoFile === 'function' && " +
      "typeof window.splitpageDesktop.videoFilePath === 'function' && typeof window.splitpageDesktop.openVideoPath === 'function'");
    record(tag + ": the bridge exposes grantVideoFile, openVideoFile, videoFilePath and openVideoPath", bridgeHas === true, String(bridgeHas));

    async function fileInput(id, filePath) {
      const made = await cdp.send("Runtime.evaluate", {
        expression: "(function(){ var i = document.createElement('input'); i.type = 'file'; i.id = " + JSON.stringify(id) + "; i.hidden = true; document.body.appendChild(i); return i; })()",
        returnByValue: false
      });
      await cdp.send("DOM.setFileInputFiles", { files: [filePath], objectId: made.result.objectId });
    }
    await fileInput("__vf", clip);
    await fileInput("__tf", notes);
    await fileInput("__xf", program);

    const token = await evalPage(cdp, "window.splitpageDesktop.grantVideoFile(document.getElementById('__vf').files[0])");
    record(tag + ": a video file with a path is granted an opaque token", typeof token === "string" && /^[0-9a-f]{32}$/.test(token), String(token));
    const again = await evalPage(cdp, "window.splitpageDesktop.grantVideoFile(document.getElementById('__vf').files[0])");
    record(tag + ": the same file is the same token", again === token, String(again));
    const made = await evalPage(cdp, "window.splitpageDesktop.grantVideoFile(new File([new Uint8Array(8)], 'forged.mp4', { type: 'video/mp4' }))");
    record(tag + ": a File the page made itself (no path) is refused", made === null, JSON.stringify(made));
    const text = await evalPage(cdp, "window.splitpageDesktop.grantVideoFile(document.getElementById('__tf').files[0])");
    record(tag + ": a document is granted too, since any file can be attached (#256)", typeof text === "string" && /^[0-9a-f]{32}$/.test(text), JSON.stringify(text));
    const exe = await evalPage(cdp, "window.splitpageDesktop.grantVideoFile(document.getElementById('__xf').files[0])");
    record(tag + ": a program is refused", exe === null, JSON.stringify(exe));

    const bogus = await evalPage(cdp, "window.splitpageDesktop.openVideoFile('" + "0".repeat(32) + "')");
    record(tag + ": a token main never gave opens nothing", !!bogus && bogus.ok === false && bogus.code === "UNKNOWN", JSON.stringify(bogus));
    const opened = await evalPage(cdp, "window.splitpageDesktop.openVideoFile(" + JSON.stringify(token) + ")");
    record(tag + ": its token opens it", !!opened && opened.ok === true, JSON.stringify(opened));
    let opens = await shell(cdp, "videoFileOpens", {});
    record(tag + ": main opened that file's real path", JSON.stringify(opens) === JSON.stringify([fs.realpathSync.native(clip)]), JSON.stringify(opens));

    await evalPage(cdp, "(function(){ var dt = new DataTransfer(); dt.items.add(document.getElementById('__vf').files[0]); " +
      "var media = document.querySelectorAll('#rows .visual-media'); media[media.length - 1].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()", { awaitPromise: false });
    const link = await poll(cdp, "(function(){ var l = document.querySelectorAll('#rows .scene-gallery-caption .scene-gallery-link.is-file'); return l.length ? l[l.length - 1].textContent : null; })()", 10000).catch(() => null);
    record(tag + ": the drop names the file in the scene's caption", link === "take one.mp4", String(link));
    const stored = await evalPage(cdp, "(function(){ var out = null; (window.__splitpageFormats.state().rows || []).forEach(function (r) { " +
      "var all = (r.imageLinks || []).slice(); (r.moreImages || []).forEach(function (it) { all = all.concat(it.links || []); }); " +
      "all.forEach(function (l) { if (l && l.name === 'take one.mp4' && l.location) out = l.location; }); }); return out; })()");
    record(tag + ": the document keeps where the file is (#259)", !!stored && stored.kind === "path" && stored.path === clip, JSON.stringify(stored));
    await evalPage(cdp, "(function(){ var l = document.querySelectorAll('#rows .scene-gallery-caption .scene-gallery-link.is-file'); l[l.length - 1].click(); return true; })()");
    opens = await pollNode(async () => {
      const list = await shell(cdp, "videoFileOpens", {});
      return list && list.length >= 2 ? list : null;
    }, 10000).catch(() => null);
    record(tag + ": its caption link opens it through main", !!opens && opens[1] === fs.realpathSync.native(clip), JSON.stringify(opens));

    const pathOf = await evalPage(cdp, "window.splitpageDesktop.videoFilePath(document.getElementById('__vf').files[0])");
    record(tag + ": the bridge reads a dropped file's path (#259)", pathOf === clip, JSON.stringify(pathOf));
    const madePath = await evalPage(cdp, "window.splitpageDesktop.videoFilePath(new File([new Uint8Array(8)], 'forged.mp4', { type: 'video/mp4' }))");
    record(tag + ": a File the page made itself has no path", madePath === null, JSON.stringify(madePath));
    const byPath = await evalPage(cdp, "window.splitpageDesktop.openVideoPath(" + JSON.stringify(clip) + ")");
    record(tag + ": a stored path opens the file through main (#259)", !!byPath && byPath.ok === true, JSON.stringify(byPath));
    opens = await shell(cdp, "videoFileOpens", {});
    record(tag + ": main opened the file's real path", !!opens && opens.length === 3 && opens[2] === fs.realpathSync.native(clip), JSON.stringify(opens));
    const tool = path.join(dir, "tool.exe");
    const shortcut = path.join(dir, "take one.lnk");
    fs.writeFileSync(tool, "MZ");
    fs.writeFileSync(shortcut, "L");
    fs.mkdirSync(path.join(dir, "folder.mp4"));
    const refused = {
      "an executable": tool, "a shortcut": shortcut, "a directory": path.join(dir, "folder.mp4"),
      "a relative path": "take one.mp4", "a path with ..": [dir, "..", path.basename(dir), "take one.mp4"].join(path.sep),
      "a network share": process.platform === "win32" ? "\\\\localhost\\c$\\take one.mp4" : "//localhost/take one.mp4",
      "a missing file": path.join(dir, "missing.mp4")
    };
    for (const [why, p] of Object.entries(refused)) {
      const got = await evalPage(cdp, "window.splitpageDesktop.openVideoPath(" + JSON.stringify(p) + ")");
      record(tag + ": a stored path to " + why + " opens nothing", !!got && got.ok === false && (got.code === "REFUSED" || got.code === "GONE"), JSON.stringify(got));
    }
    opens = await shell(cdp, "videoFileOpens", {});
    record(tag + ": main opened nothing for the refused paths", !!opens && opens.length === 3, JSON.stringify(opens));

    fs.rmSync(clip);
    const gone = await evalPage(cdp, "window.splitpageDesktop.openVideoFile(" + JSON.stringify(token) + ")");
    record(tag + ": a file since deleted answers GONE", !!gone && gone.ok === false && gone.code === "GONE", JSON.stringify(gone));
    const goneByPath = await evalPage(cdp, "window.splitpageDesktop.openVideoPath(" + JSON.stringify(clip) + ")");
    record(tag + ": a stored path to a file since deleted answers GONE", !!goneByPath && goneByPath.ok === false && goneByPath.code === "GONE", JSON.stringify(goneByPath));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(dir);
  }
}

async function caseGalleryVideoBundle(target) {
  const tag = target.name + " gallery: a dropped video is copied beside the script and opens from there after a restart (#259)";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-bundle-"));
  const drops = path.join(dir, "drops");
  fs.mkdirSync(drops);
  const clip = path.join(drops, "take one.mp4");
  const second = path.join(drops, "take two.mp4");
  fs.writeFileSync(clip, Buffer.alloc(3 * 1024 * 1024, 7));
  fs.writeFileSync(second, Buffer.alloc(2048, 3));
  const scriptPath = writeFixture(dir, "Episode 12.splitpage", "Bundle Smoke", [["Wide", "One."], ["Close", "Two."]]);
  const folder = path.join(dir, "Episode 12 files");
  const copyDir = path.join(dir, "copy");
  fs.mkdirSync(copyDir);
  const copyPath = path.join(copyDir, "Episode 12 v2.splitpage");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const locationOf = (name) => "(function(){ var out = null; (window.__splitpageFormats.state().rows || []).forEach(function (r) { " +
    "var all = (r.imageLinks || []).slice(); (r.moreImages || []).forEach(function (it) { all = all.concat(it.links || []); }); " +
    "all.forEach(function (l) { if (l && l.name === " + JSON.stringify(name) + " && l.location) out = l.location; }); }); return out; })()";
  const modalOpen = "(function(){ var m = document.getElementById('bundle-modal'); return !!m && !m.hidden; })()";
  async function drop(cdp, id, filePath) {
    const made = await cdp.send("Runtime.evaluate", {
      expression: "(function(){ var i = document.createElement('input'); i.type = 'file'; i.id = " + JSON.stringify(id) + "; i.hidden = true; document.body.appendChild(i); return i; })()",
      returnByValue: false
    });
    await cdp.send("DOM.setFileInputFiles", { files: [filePath], objectId: made.result.objectId });
    await evalPage(cdp, "(function(){ var dt = new DataTransfer(); dt.items.add(document.getElementById(" + JSON.stringify(id) + ").files[0]); " +
      "var media = document.querySelectorAll('#rows .visual-media'); media[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()", { awaitPromise: false });
  }
  let app = null;
  try {
    app = await launchApp(target, { label: "gallery-video-bundle", userDataDir, fixtures: [scriptPath] });
    await waitForRows(app.cdp, 20000);
    let cdp = app.cdp;
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === 'Bundle Smoke'", 20000).catch(() => false);
    const bridgeHas = await evalPage(cdp, "['bundleVideoFile','onBundleCarry','cancelBundle','openBundledFile'].every(function (k) { return typeof window.splitpageDesktop[k] === 'function'; }) && " +
      "!('carryBundle' in window.splitpageDesktop) && !('followBundle' in window.splitpageDesktop)");
    record(tag + ": the bridge exposes bundleVideoFile, onBundleCarry, cancelBundle and openBundledFile, and no way to ask for a carry or a follow", bridgeHas === true, String(bridgeHas));

    await drop(cdp, "__b1", clip);
    const asked = await poll(cdp, modalOpen, 10000).catch(() => false);
    const title = await evalPage(cdp, "document.getElementById('bundle-title').textContent");
    const focused = await evalPage(cdp, "document.activeElement && document.activeElement.id");
    record(tag + ": the drop asks whether to add the video to the folder, with Copy it as the default", !!asked && title === "Add this video to the script's folder?" && focused === "bundle-accept",
      JSON.stringify({ asked, title, focused }));
    await evalPage(cdp, "document.getElementById('bundle-accept').click()");
    const bundled = await poll(cdp, "(function(){ var l = " + locationOf("take one.mp4") + "; return l && l.kind === 'bundled' ? l : null; })()", 20000).catch(() => null);
    record(tag + ": the link now names the copy, not a path", !!bundled && bundled.name === "take one.mp4" && !("path" in bundled), JSON.stringify(bundled));
    const copied = path.join(folder, "take one.mp4");
    record(tag + ": the copy is in “Episode 12 files” beside the script, byte for byte",
      fs.existsSync(copied) && fs.statSync(copied).size === fs.statSync(clip).size, JSON.stringify(fs.existsSync(folder) ? fs.readdirSync(folder) : null));

    await drop(cdp, "__b2", second);
    const askedAgain = await poll(cdp, modalOpen, 10000).catch(() => false);
    await evalPage(cdp, "document.getElementById('bundle-decline').click()");
    await sleep(300);
    const declined = await evalPage(cdp, locationOf("take two.mp4"));
    record(tag + ": declining keeps the dropped file's path and copies nothing", !!askedAgain && !!declined && declined.kind === "path" && declined.path === second &&
      !fs.existsSync(path.join(folder, "take two.mp4")), JSON.stringify({ askedAgain, declined }));

    await evalPage(cdp, "window.__splitpageFormats.save()");
    const saved = await pollNode(async () => fs.readFileSync(scriptPath, "utf8").includes("\"bundled\"") || null, 10000).catch(() => false);
    record(tag + ": the saved script holds the copy's name and no path for it", !!saved && !fs.readFileSync(scriptPath, "utf8").includes(JSON.stringify(clip).slice(1, -1)), "");
    await teardown(app, tag + " (first launch)");
    app = null;

    app = await launchApp(target, { label: "gallery-video-bundle-relaunch", userDataDir, dialogs: [copyPath] });
    await waitForRows(app.cdp, 20000);
    cdp = app.cdp;
    const back = await poll(cdp, "(function(){ var l = " + locationOf("take one.mp4") + "; return l && l.kind === 'bundled' ? l.name : null; })()", 20000).catch(() => null);
    record(tag + ": after a restart the script still links to the copy", back === "take one.mp4", String(back));
    await evalPage(cdp, "(function(){ var l = Array.prototype.filter.call(document.querySelectorAll('#rows .scene-gallery-caption .scene-gallery-link.is-file'), " +
      "function (a) { return a.textContent === 'take one.mp4'; }); l[0].click(); return l.length; })()");
    let opens = await pollNode(async () => { const list = await shell(cdp, "videoFileOpens", {}); return list && list.length ? list : null; }, 10000).catch(() => null);
    record(tag + ": its caption link opens the copy through main", !!opens && opens[0] === fs.realpathSync.native(copied), JSON.stringify(opens));

    fs.writeFileSync(path.join(folder, "tool.exe"), "MZ");
    const refused = {
      "a name with ..": "..\\drops\\take one.mp4", "an absolute path": clip, "a network share": "\\\\localhost\\c$\\take one.mp4",
      "an executable": "tool.exe", "a missing file": "missing.mp4"
    };
    for (const [why, name] of Object.entries(refused)) {
      const got = await evalPage(cdp, "window.splitpageDesktop.openBundledFile(" + JSON.stringify(name) + ")");
      record(tag + ": a bundled name that is " + why + " opens nothing", !!got && got.ok === false && (got.code === "REFUSED" || got.code === "GONE"), JSON.stringify(got));
    }
    const forged = await evalPage(cdp, "window.splitpageDesktop.bundleVideoFile(" + JSON.stringify("0".repeat(32)) + ", 'bundle1')");
    record(tag + ": a token main never gave copies nothing", !!forged && forged.ok === false && forged.code === "UNKNOWN", JSON.stringify(forged));
    opens = await shell(cdp, "videoFileOpens", {});
    record(tag + ": main opened nothing for the refused names", !!opens && opens.length === 1, JSON.stringify(opens));

    fs.writeFileSync(path.join(folder, "not linked.mp4"), Buffer.alloc(1024, 9));
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('save-as')", { awaitPromise: false });
    const saveAsked = await poll(cdp, "(function(){ var m = document.getElementById('bundle-save-modal'); return !!m && !m.hidden; })()", 10000).catch(() => false);
    const saveTitle = await evalPage(cdp, "document.getElementById('bundle-save-title').textContent");
    const saveCopy = await evalPage(cdp, "document.getElementById('bundle-save-copy').textContent");
    const saveFocused = await evalPage(cdp, "document.activeElement && document.activeElement.id");
    record(tag + ": Save As asks whether to copy the files, with Copy files and its size as the default", !!saveAsked &&
      saveTitle === "Save the files with this script?" && saveCopy === "Copy files (3 MB)" && saveFocused === "bundle-save-copy",
      JSON.stringify({ saveAsked, saveTitle, saveCopy, saveFocused }));
    record(tag + ": the prompt is asked before the new script is written", !fs.existsSync(copyPath), "");
    await evalPage(cdp, "document.getElementById('bundle-save-copy').click()");
    const carried = path.join(copyDir, "Episode 12 v2 files", "take one.mp4");
    const landed = await pollNode(async () => (fs.existsSync(carried) && fs.statSync(carried).size === fs.statSync(clip).size) || null, 20000).catch(() => false);
    const there = fs.existsSync(path.dirname(carried)) ? fs.readdirSync(path.dirname(carried)) : null;
    record(tag + ": Save As copies the videos the script links beside the new script, and nothing it does not link", !!landed &&
      JSON.stringify(there) === JSON.stringify(["take one.mp4"]), JSON.stringify(there));
    record(tag + ": the original copy stays where it was", fs.existsSync(copied), "");
  } finally {
    if (app) await teardown(app, tag, { expectForceKill: ENDS_DIRTY });
    rmrf(userDataDir);
    rmrf(dir);
  }
}

async function caseCreateBundle(target) {
  const tag = target.name + " Create bundle: old document paths copy without granting Move (#260)";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-create-bundle-"));
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  const source = path.join(outside, "brief.pdf");
  const bytes = Buffer.from("production brief");
  fs.writeFileSync(source, bytes);
  const script = writeFixture(dir, "Episode 12.splitpage", "Create Bundle Smoke", [["Wide", "One."]]);
  const state = JSON.parse(fs.readFileSync(script, "utf8"));
  state.rows[0].imageLinks = [{ name: "brief.pdf", size: bytes.length, location: { kind: "path", path: source }, poster: true }];
  fs.writeFileSync(script, JSON.stringify(state));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "create-bundle", userDataDir, fixtures: [script] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    const bar = await poll(cdp, "!document.getElementById('bundle-outside-bar').hidden", 10000).catch(() => false);
    record(tag + ": opening the old script shows the outside-files bar without a dialog", bar === true &&
      await evalPage(cdp, "document.getElementById('bundle-modal').hidden"));
    await evalPage(cdp, "document.getElementById('bundle-outside-create').click()");
    const asked = await poll(cdp, "!document.getElementById('bundle-modal').hidden", 10000).catch(() => false);
    const text = await evalPage(cdp, "({title:document.getElementById('bundle-title').textContent,path:document.getElementById('bundle-create-paths').textContent," +
      "moveHidden:document.getElementById('bundle-move').hidden,focused:document.activeElement.id})");
    record(tag + ": the dialog lists the full path, defaults to Copy and hides Move", asked && text.title === "Create bundle?" &&
      text.path === source && text.moveHidden && text.focused === "bundle-accept", JSON.stringify(text));
    const refused = await evalPage(cdp, "window.splitpageDesktop.bundlePath(" + JSON.stringify(source) + ", 'forgedmove', 'move')");
    record(tag + ": main refuses a forged Move for the document path", refused && refused.ok === false && refused.code === "REFUSED", JSON.stringify(refused));
    await evalPage(cdp, "document.getElementById('bundle-accept').click()");
    const copied = path.join(dir, "Episode 12 files", "brief.pdf");
    const linked = await poll(cdp, "(window.__splitpageFormats.state().rows[0].imageLinks||[]).some(function(l){return l.location && l.location.kind === 'bundled' && l.location.name === 'brief.pdf';})", 10000).catch(() => false);
    record(tag + ": Copy links the published file and keeps the original byte for byte", linked && fs.existsSync(copied) &&
      fs.readFileSync(copied).equals(bytes) && fs.readFileSync(source).equals(bytes));
    await evalPage(cdp, "window.__splitpageFormats.save()");
    const saved = await pollNode(async () => JSON.parse(fs.readFileSync(script, "utf8")).rows[0].imageLinks[0].location.kind === "bundled", 10000).catch(() => false);
    record(tag + ": the normal save writes the bundled name", saved === true);
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('create-bundle')", { awaitPromise: false });
    const menu = await poll(cdp, "!document.getElementById('bundle-modal').hidden", 10000).catch(() => false);
    record(tag + ": the native File command opens the same dialog, with nothing left to copy", menu &&
      await evalPage(cdp, "document.getElementById('bundle-accept').disabled && document.getElementById('bundle-move').hidden"));
    await evalPage(cdp, "document.getElementById('bundle-decline').click()");
  } finally {
    if (app) await teardown(app, tag);
    rmrf(userDataDir);
    rmrf(dir);
  }
}

async function caseGalleryAttachFile(target) {
  const tag = target.name + " gallery: an attached PDF is copied beside the script and opens after a restart; a program is refused (#256)";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-attach-"));
  const drops = path.join(dir, "drops");
  fs.mkdirSync(drops);
  const brief = path.join(drops, "brief.pdf");
  const tool = path.join(drops, "setup.exe");
  const bare = path.join(drops, "README");
  fs.writeFileSync(brief, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(4096, 1)]));
  fs.writeFileSync(tool, "MZ");
  fs.writeFileSync(bare, "no extension");
  const scriptPath = writeFixture(dir, "Episode 12.splitpage", "Attach Smoke", [["Wide", "One."], ["Close", "Two."]]);
  const folder = path.join(dir, "Episode 12 files");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const linksNamed = (name) => "(function(){ var out = []; (window.__splitpageFormats.state().rows || []).forEach(function (r) { " +
    "var all = (r.imageLinks || []).slice(); (r.moreImages || []).forEach(function (it) { all = all.concat(it.links || []); }); " +
    "all.forEach(function (l) { if (l && l.name === " + JSON.stringify(name) + ") out.push(l); }); }); return out; })()";
  const modalOpen = "(function(){ var m = document.getElementById('bundle-modal'); return !!m && !m.hidden; })()";
  async function drop(cdp, id, filePath) {
    const made = await cdp.send("Runtime.evaluate", {
      expression: "(function(){ var i = document.createElement('input'); i.type = 'file'; i.id = " + JSON.stringify(id) + "; i.hidden = true; document.body.appendChild(i); return i; })()",
      returnByValue: false
    });
    await cdp.send("DOM.setFileInputFiles", { files: [filePath], objectId: made.result.objectId });
    await evalPage(cdp, "(function(){ var dt = new DataTransfer(); dt.items.add(document.getElementById(" + JSON.stringify(id) + ").files[0]); " +
      "var media = document.querySelectorAll('#rows .visual-media'); media[0].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()", { awaitPromise: false });
  }
  let app = null;
  try {
    app = await launchApp(target, { label: "gallery-attach-file", userDataDir, fixtures: [scriptPath] });
    await waitForRows(app.cdp, 20000);
    let cdp = app.cdp;
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === 'Attach Smoke'", 20000).catch(() => false);
    const button = await evalPage(cdp, "(function(){ var b = document.querySelector('#rows [data-action=\"image-add\"]'); return b ? b.textContent : null; })()");
    record(tag + ": an empty beat's button says Attach", button === "Attach", String(button));

    await drop(cdp, "__a1", brief);
    const asked = await poll(cdp, modalOpen, 10000).catch(() => false);
    const title = await evalPage(cdp, "document.getElementById('bundle-title').textContent");
    const focused = await evalPage(cdp, "document.activeElement && document.activeElement.id");
    const buttons = await evalPage(cdp, "Array.prototype.map.call(document.querySelectorAll('#bundle-modal .modal-footer-actions button'), function (b) { return b.textContent; })");
    record(tag + ": the drop asks Copy, Move or Leave for the file, with Copy it as the default", !!asked && title === "Add this file to the script's folder?" && focused === "bundle-accept" &&
      JSON.stringify(buttons) === JSON.stringify(["Leave it where it is", "Move it", "Copy it"]), JSON.stringify({ asked, title, focused, buttons }));
    await evalPage(cdp, "document.getElementById('bundle-accept').click()");
    const bundled = await poll(cdp, "(function(){ var l = " + linksNamed("brief.pdf") + "[0]; return l && l.location && l.location.kind === 'bundled' ? l.location : null; })()", 20000).catch(() => null);
    record(tag + ": the PDF's link names the copy, not a path", !!bundled && bundled.name === "brief.pdf" && !("path" in bundled), JSON.stringify(bundled));
    const copied = path.join(folder, "brief.pdf");
    record(tag + ": the copy is in “Episode 12 files”, byte for byte",
      fs.existsSync(copied) && fs.statSync(copied).size === fs.statSync(brief).size, JSON.stringify(fs.existsSync(folder) ? fs.readdirSync(folder) : null));
    const chip = await evalPage(cdp, "(function(){ var l = Array.prototype.filter.call(document.querySelectorAll('#rows .scene-gallery-line'), function (x) { " +
      "return x.querySelector('.scene-gallery-link') && x.querySelector('.scene-gallery-link').textContent === 'brief.pdf'; })[0]; " +
      "return l ? { host: l.querySelector('.scene-gallery-host').textContent, icon: !!l.querySelector('.scene-gallery-file-icon'), tiles: document.querySelectorAll('#rows .row')[0].querySelectorAll('.scene-gallery-tile').length } : null; })()");
    record(tag + ": the beat shows the file as a line with its type and an icon, not as a picture", !!chip && chip.host === "PDF" && chip.icon && chip.tiles === 0, JSON.stringify(chip));

    const notes = path.join(drops, "notes.pdf");
    fs.writeFileSync(notes, Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(8192, 2)]));
    const notesBytes = fs.readFileSync(notes);
    await drop(cdp, "__a3", notes);
    await poll(cdp, modalOpen, 10000).catch(() => false);
    await evalPage(cdp, "document.getElementById('bundle-move').click()");
    const movedTo = await poll(cdp, "(function(){ var l = " + linksNamed("notes.pdf") + "[0]; return l && l.location && l.location.kind === 'bundled' ? l.location.name : null; })()", 20000).catch(() => null);
    const movedFile = path.join(folder, "notes.pdf");
    record(tag + ": Move it moves the file into “Episode 12 files”: the link names it there, the original is gone, and the bytes are the same",
      movedTo === "notes.pdf" && !fs.existsSync(notes) && fs.existsSync(movedFile) && fs.readFileSync(movedFile).equals(notesBytes),
      JSON.stringify({ movedTo, original: fs.existsSync(notes), folder: fs.existsSync(folder) ? fs.readdirSync(folder) : null }));
    const movedToast = await toastContaining(cdp, "Moved “notes.pdf” to “Episode 12 files”.", 5000).catch(() => false);
    record(tag + ": the move says so", !!movedToast, "");
    const forgedMove = await evalPage(cdp, "window.splitpageDesktop.moveVideoFile(" + JSON.stringify("0".repeat(32)) + ", 'bundle9')");
    record(tag + ": main refuses to move a file it never granted", !!forgedMove && forgedMove.ok === false && forgedMove.code === "UNKNOWN", JSON.stringify(forgedMove));

    await drop(cdp, "__a2", tool);
    const toast = await toastContaining(cdp, "“setup.exe” wasn't attached.", 5000).catch(() => false);
    await sleep(300);
    const toolLinks = await evalPage(cdp, linksNamed("setup.exe"));
    record(tag + ": a dropped program is refused with a word and attaches nothing", !!toast && Array.isArray(toolLinks) && toolLinks.length === 0 &&
      !(await evalPage(cdp, modalOpen)), JSON.stringify({ toast: !!toast, toolLinks }));
    const forgedGrant = await evalPage(cdp, "window.splitpageDesktop.openVideoFile(" + JSON.stringify("0".repeat(32)) + ")");
    record(tag + ": a token main never gave opens nothing", !!forgedGrant && forgedGrant.ok === false && forgedGrant.code === "UNKNOWN", JSON.stringify(forgedGrant));

    await evalPage(cdp, "window.__splitpageFormats.save()");
    const saved = await pollNode(async () => fs.readFileSync(scriptPath, "utf8").includes("brief.pdf") || null, 10000).catch(() => false);
    record(tag + ": the saved script holds the copy's name and no path for it", !!saved && !fs.readFileSync(scriptPath, "utf8").includes(JSON.stringify(brief).slice(1, -1)), "");
    await teardown(app, tag + " (first launch)");
    app = null;

    app = await launchApp(target, { label: "gallery-attach-file-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    cdp = app.cdp;
    const back = await poll(cdp, "(function(){ var l = " + linksNamed("brief.pdf") + "[0]; return l && l.location && l.location.kind === 'bundled' ? l.location.name : null; })()", 20000).catch(() => null);
    record(tag + ": after a restart the script still links to the copied PDF", back === "brief.pdf", String(back));
    await evalPage(cdp, "(function(){ var l = Array.prototype.filter.call(document.querySelectorAll('#rows .scene-gallery-caption .scene-gallery-link.is-file'), " +
      "function (a) { return a.textContent === 'brief.pdf'; }); l[0].click(); return l.length; })()");
    let opens = await pollNode(async () => { const list = await shell(cdp, "videoFileOpens", {}); return list && list.length ? list : null; }, 10000).catch(() => null);
    record(tag + ": clicking the PDF opens the copy through main", !!opens && opens[0] === fs.realpathSync.native(copied), JSON.stringify(opens));

    fs.writeFileSync(path.join(folder, "setup.exe"), "MZ");
    fs.writeFileSync(path.join(folder, "README"), "x");
    const refused = [
      ["openBundledFile", "a program in the folder", "setup.exe"], ["openBundledFile", "an extensionless file in the folder", "README"],
      ["openBundledFile", "a name with ..", "..\\drops\\brief.pdf"], ["openVideoPath", "a stored path to a program", tool],
      ["openVideoPath", "a stored path to an extensionless file", bare], ["openVideoPath", "a network share", "\\\\localhost\\c$\\brief.pdf"]
    ];
    for (const [method, why, arg] of refused) {
      const got = await evalPage(cdp, "window.splitpageDesktop." + method + "(" + JSON.stringify(arg) + ")");
      record(tag + ": " + why + " opens nothing", !!got && got.ok === false && (got.code === "REFUSED" || got.code === "GONE"), JSON.stringify(got));
    }
    const pathOpen = await evalPage(cdp, "window.splitpageDesktop.openVideoPath(" + JSON.stringify(brief) + ")");
    opens = await shell(cdp, "videoFileOpens", {});
    record(tag + ": a stored path to the PDF opens, and main opened nothing refused", !!pathOpen && pathOpen.ok === true && !!opens && opens.length === 2 &&
      opens.every((p) => /brief\.pdf$/i.test(p)), JSON.stringify({ pathOpen, opens }));
  } finally {
    if (app) await teardown(app, tag, { expectForceKill: ENDS_DIRTY });
    rmrf(userDataDir);
    rmrf(dir);
  }
}

function zipEntries(file) {
  const buf = fs.readFileSync(file);
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const out = new Map();
  if (e < 0) return out;
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < buf.readUInt16LE(e + 10); i++) {
    const method = buf.readUInt16LE(p + 10), packed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const at = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const data = buf.subarray(start, start + packed);
    out.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function caseGalleryExportWithFiles(target) {
  const tag = target.name + " gallery: Export with the script's files writes one zip whose script links its files by bundled name (#260)";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-export-files-"));
  const folder = path.join(dir, "Episode 12 files");
  const drops = path.join(dir, "drops");
  const out = path.join(dir, "out");
  [folder, drops, out].forEach((d) => fs.mkdirSync(d));
  const take = Buffer.alloc(64 * 1024, 7);
  fs.writeFileSync(path.join(folder, "take.mp4"), take);
  fs.writeFileSync(path.join(folder, "unlinked.mp4"), "not linked");
  const brief = path.join(drops, "brief.pdf");
  fs.writeFileSync(brief, "%PDF-1.4 brief");
  const scriptPath = path.join(dir, "Episode 12.splitpage");
  const links = [
    { name: "take.mp4", size: take.length, location: { kind: "bundled", name: "take.mp4" } },
    { name: "brief.pdf", size: 14, location: { kind: "path", path: brief } },
    { name: "gone.mov", size: 3, location: { kind: "bundled", name: "gone.mov" } }
  ];
  fs.writeFileSync(scriptPath, JSON.stringify({ title: "Export Smoke", rows: [
    { visualText: "<p>Wide</p>", audioText: "<p>One.</p>", imageLinks: links }, { visualText: "<p>Close</p>", audioText: "<p>Two.</p>" }
  ] }, null, 2), "utf8");
  const scriptBefore = fs.readFileSync(scriptPath);
  const zipPath = path.join(out, "Shared.zip");
  const replacedPath = path.join(out, "Replaced.zip");
  fs.writeFileSync(replacedPath, "the old zip");
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  async function exportFromDialog(cdp) {
    await evalPage(cdp, "window.__desktopTest.runMenuCommand('export')", { awaitPromise: false });
    await poll(cdp, "!document.getElementById('export-modal').hidden", 10000);
    await evalPage(cdp, "document.querySelector('.export-card[data-format=\"splitpage\"] input').click()");
    await evalPage(cdp, "(function(){ var b = document.querySelector('#export-options input[data-toggle=\"files\"]'); if (b && !b.checked) b.click(); return !!b; })()");
    const summary = await poll(cdp, "(function(){ var t = document.getElementById('export-summary').textContent; return t.indexOf('in a folder beside the script') !== -1 ? t : null; })()", 10000).catch(() => null);
    const fileName = await evalPage(cdp, "document.getElementById('export-filename').textContent");
    await evalPage(cdp, "document.getElementById('export-go').click()");
    return { summary, fileName };
  }
  let app = null;
  try {
    app = await launchApp(target, { label: "gallery-export-files", userDataDir, fixtures: [scriptPath], dialogs: [zipPath, replacedPath] });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === 'Export Smoke'", 20000).catch(() => false);
    const first = await exportFromDialog(cdp);
    record(tag + ": the option names the bundled file, its size and the two that can't go in, and the name ends “(with files).zip”",
      !!first.summary && first.summary.indexOf("1 file (") !== -1 &&
      first.summary.indexOf("2 files can't be included: missing, outside the script's folder, or a type Splitpage doesn't attach") !== -1 &&
      / \(with files\)\.zip$/.test(first.fileName), JSON.stringify(first));
    const done = await toastContaining(cdp, "with 1 file.", 20000).catch(() => false);
    const left = await toastContaining(cdp, "2 files couldn't be included in “Shared.zip”.", 5000).catch(() => false);
    record(tag + ": it says so when done, and a notice counts the files that couldn't be included", !!done && !!left, JSON.stringify({ done, left }));
    const entries = fs.existsSync(zipPath) ? zipEntries(zipPath) : new Map();
    const names = [...entries.keys()];
    const scriptName = names.find((n) => /\.splitpage$/.test(n)) || "";
    const files = scriptName.replace(/\.splitpage$/, " files/");
    record(tag + ": the zip holds the script and only its bundled file, in “<script> files/”; a path link's file is never read",
      names.length === 3 && names.indexOf(files) === 1 && entries.has(files + "take.mp4") && !entries.has(files + "brief.pdf") &&
      entries.get(files + "take.mp4").equals(take) && !fs.readFileSync(zipPath).includes(Buffer.from("%PDF-1.4 brief")), JSON.stringify(names));
    let zipped = null;
    try { zipped = JSON.parse(entries.get(scriptName).toString("utf8")); } catch { }
    const locations = zipped ? zipped.rows[0].imageLinks.map((l) => l.location) : null;
    record(tag + ": the zipped script links its file by bundled name, and keeps the path link and the missing one as they were",
      JSON.stringify(locations) === JSON.stringify([{ kind: "bundled", name: "take.mp4" }, { kind: "path", path: brief }, { kind: "bundled", name: "gone.mov" }]) &&
      !("docId" in zipped), JSON.stringify(locations));
    record(tag + ": the script on disk and the open document are unchanged", fs.readFileSync(scriptPath).equals(scriptBefore) &&
      (await evalPage(cdp, "window.__splitpageFormats.state().rows[0].imageLinks[1].location.kind")) === "path", "");
    await evalPage(cdp, "document.querySelectorAll('.toast').forEach(function (t) { t.remove(); }); true");
    await exportFromDialog(cdp);
    const replaced = await toastContaining(cdp, "“Replaced.zip” with 1 file.", 20000).catch(() => false);
    const again = fs.existsSync(replacedPath) && !fs.readFileSync(replacedPath).equals(Buffer.from("the old zip")) ? zipEntries(replacedPath) : new Map();
    record(tag + ": a name the save dialog returned after its Replace prompt is overwritten with the whole zip, and nothing is left beside it",
      !!replaced && [...again.keys()].length === 3 && !!again.get(files + "take.mp4") && again.get(files + "take.mp4").equals(take) &&
      fs.readdirSync(out).sort().join() === "Replaced.zip,Shared.zip",
      JSON.stringify({ replaced: !!replaced, names: [...again.keys()], out: fs.readdirSync(out) }));
    const forged = await evalPage(cdp, "window.splitpageDesktop.exportBundle('export9', " + JSON.stringify("0".repeat(32)) + ")");
    record(tag + ": a file id no export dialog chose writes nothing", !!forged && forged.ok === false && forged.code === "UNKNOWN", JSON.stringify(forged));
  } finally {
    if (app) await teardown(app, tag, { expectForceKill: ENDS_DIRTY });
    rmrf(userDataDir);
    rmrf(dir);
  }
}

async function caseGalleryVideoThumbnail(target) {
  const tag = target.name + " gallery: a pasted video link's thumbnail comes through main, by host and id (#141)";
  const jpeg = Buffer.from([0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 1, 14, 1, 224, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 7, 0xFF, 0xD9]);
  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 128, 0, 0, 1, 104]).copy(png);
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie || "", referer: req.headers.referer || "" });
    const base = "http://127.0.0.1:" + server.address().port;
    if (req.url === "/youtubeThumbs/vi/dQw4w9WgXcQ/hqdefault.jpg") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(jpeg); return; }
    if (req.url === "/youtubeThumbs/vi/zzzzzzzzzzz/hqdefault.jpg") { res.writeHead(302, { location: "/youtubeThumbs/vi/dQw4w9WgXcQ/hqdefault.jpg" }); res.end(); return; }
    if (req.url === "/youtubeThumbs/vi/bigbigbigbi/hqdefault.jpg") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(Buffer.concat([jpeg, Buffer.alloc(2 * 1024 * 1024)])); return; }
    if (req.url.startsWith("/vimeoOembed/api/oembed.json?url=")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "video", thumbnail_url: base + "/vimeoThumbs/video/1-abc-d_640" }));
      return;
    }
    if (req.url.startsWith("/dropbox/temp_thumb_from_token/c/abcdefghij?rlkey=klmnopqrst&")) { res.writeHead(302, { location: base + "/dropboxThumbs/p/thumb/a" }); res.end(); return; }
    if (req.url.startsWith("/dropbox/temp_thumb_from_token/c/abcdefghij?rlkey=loginlogin&")) { res.writeHead(302, { location: base + "/dropbox/login" }); res.end(); return; }
    if (req.url === "/dropboxThumbs/p/thumb/a") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end(jpeg); return; }
    if (req.url === "/vimeoThumbs/video/1-abc-d_640") { res.writeHead(200, { "content-type": "image/png" }); res.end(png); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const call = (host, ref) => "window.splitpageDesktop.videoThumbnail(" + JSON.stringify(host) + ", " + JSON.stringify(ref) + ").then(function (r) { " +
    "return r && r.ok ? { ok: true, mime: r.mime, isView: ArrayBuffer.isView(r.bytes), length: r.bytes.length, first: r.bytes[0] } : r; })";
  let app = null;
  try {
    app = await launchApp(target, { label: "gallery-video-thumbnail", env: { SPLITPAGE_TEST_VIDEO_BASE: base } });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const has = await evalPage(cdp, "typeof window.splitpageDesktop.videoThumbnail === 'function'");
    record(tag + ": the bridge exposes videoThumbnail", has === true, String(has));

    const yt = await evalPage(cdp, call("youtube", "dQw4w9WgXcQ"));
    record(tag + ": a YouTube id's thumbnail comes back as bytes", !!yt && yt.ok === true && yt.mime === "image/jpeg" && yt.isView === true && yt.length === jpeg.length && yt.first === 0xFF, JSON.stringify(yt));
    const vm = await evalPage(cdp, call("vimeo", "76979871"));
    record(tag + ": a Vimeo id's thumbnail comes through its oEmbed answer", !!vm && vm.ok === true && vm.mime === "image/png", JSON.stringify(vm));
    const db = await evalPage(cdp, call("dropbox", "abcdefghij:klmnopqrst"));
    record(tag + ": a Dropbox link's thumbnail comes through its one redirect", !!db && db.ok === true && db.mime === "image/jpeg" && db.length === jpeg.length, JSON.stringify(db));
    const login = await evalPage(cdp, call("dropbox", "abcdefghij:loginlogin"));
    record(tag + ": a Dropbox redirect to anything but a preview is not followed",
      !!login && login.ok === false && login.code === "BAD_REDIRECT" && !seen.some((s) => s.url === "/dropbox/login"), JSON.stringify(login));
    const oembed = seen.filter((s) => s.url.startsWith("/vimeoOembed/"))[0];
    record(tag + ": the oEmbed question names the video's page on vimeo.com and nothing else",
      !!oembed && oembed.url === "/vimeoOembed/api/oembed.json?url=" + encodeURIComponent("https://vimeo.com/76979871") + "&width=640", JSON.stringify(oembed));
    record(tag + ": no cookie and no referrer is sent", seen.every((s) => !s.cookie && !s.referer), JSON.stringify(seen));

    let before = seen.length;
    const redirected = await evalPage(cdp, call("youtube", "zzzzzzzzzzz"));
    record(tag + ": a redirect is not followed", !!redirected && redirected.ok === false && seen.length === before + 1, JSON.stringify(redirected) + " " + (seen.length - before));
    const big = await evalPage(cdp, call("youtube", "bigbigbigbi"));
    record(tag + ": more than 1 MiB is refused", !!big && big.ok === false && big.code === "TOO_LARGE", JSON.stringify(big));
    const gone = await evalPage(cdp, call("youtube", "nnnnnnnnnnn"));
    record(tag + ": a video with no thumbnail answers NOT_FOUND", !!gone && gone.ok === false && gone.code === "NOT_FOUND", JSON.stringify(gone));

    before = seen.length;
    const refused = [];
    for (const [host, ref] of [["youtube", "https://evil.example/x.jpg"], ["loom", "dQw4w9WgXcQ"], ["https://i.ytimg.com", "dQw4w9WgXcQ"], ["vimeo", "dQw4w9WgXcQ"]]) {
      refused.push(await evalPage(cdp, call(host, ref)));
    }
    record(tag + ": a URL, another host, or an id of the wrong kind is refused and fetches nothing",
      refused.every((r) => r && r.ok === false) && seen.length === before, JSON.stringify(refused) + " " + (seen.length - before));

    await evalPage(cdp, "(function(){ var el = document.querySelector('#rows .row .audio-cell .cell-editable'); el.focus(); var d = new DataTransfer(); " +
      "d.setData('text/plain', 'https://youtu.be/dQw4w9WgXcQ'); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); return true; })()");
    const landed = await poll(cdp, "(function(){ var r = window.__splitpageFormats.state().rows[0]; var all = [r].concat(r.moreImages || []); " +
      "var hit = all.filter(function (it) { var l = (it.imageLinks || it.links || []).filter(function (x) { return x.poster && x.href === 'https://youtu.be/dQw4w9WgXcQ'; })[0]; return l && it.imageRef; })[0]; " +
      "return hit ? hit.imageRef.width + 'x' + hit.imageRef.height : null; })()", 10000).catch(() => null);
    record(tag + ": a pasted link's thumbnail lands in the scene's gallery", landed === "480x270", String(landed));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    await new Promise((resolve) => server.close(resolve));
  }
}

async function caseDraftCrashDirtyFile(target, fixturesDir) {
  const tag = target.name + " draft crash-recovery: renderer crash of a dirty file tab";
  const filePath = writeFixture(fixturesDir, "case-n-dirty-file-" + Date.now() + ".splitpage", "Dirty File Doc", [["a", "b"]]);
  const marker = "MARKER-DIRTYFILE-" + Date.now();
  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "draft-crash-dirty-file", fixtures: [filePath] });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    const cdp = app.cdp;

    await addMarkerRow(cdp, marker);
    const write = await flushDraft(cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));

    await crashRenderer(cdp);
    await sleep(1000);

    const reconnected = await findPageTarget(app.port, 30000, { tabId });
    cdp2 = new CDPConn(reconnected.webSocketDebuggerUrl);
    await cdp2.open();
    await waitForRows(cdp2, 20000);

    const gotMarker = await waitForMarker(cdp2, marker, 20000);
    record(tag + ": the reloaded tab still holds the unsaved edit", !!gotMarker);

    const status = await draftStatusFor(cdp2);
    record(tag + ": splitpage:test-draft-status reports hasDraft:true after the crash reload", !!status && status.hasDraft === true, JSON.stringify(status));
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
  }
}

async function caseDraftFileChangedOnDisk(target, fixturesDir) {
  const tag = target.name + " draft crash-recovery: file changed on disk while down (merge)";
  const fileName = "case-n-changed-" + Date.now() + ".splitpage";
  const filePath = writeFixture(fixturesDir, fileName, "Changed On Disk Doc", [["a", "b"]]);
  const marker = "MARKER-CHANGED-MINE-" + Date.now();
  const diskMarker = "MARKER-CHANGED-DISK-" + Date.now();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "draft-file-changed-a", userDataDir, fixtures: [filePath] });
    await waitForRows(app.cdp, 20000);
    await addMarkerRow(app.cdp, marker);
    const write = await flushDraft(app.cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));
    await crashApp(app);
    app = null;

    writeFixture(fixturesDir, fileName, "Changed On Disk Doc", [["a", "b"], [diskMarker, "x"]]);
    const diskTextBeforeRelaunch = fs.readFileSync(filePath, "utf8");

    app = await launchApp(target, { label: "draft-file-changed-b", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const gotMine = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the recovered edit is merged in", !!gotMine);
    const gotDisk = await markerPresent(cdp, diskMarker);
    record(tag + ": the disk's own change (the merge ancestor's counterpart) survives too", !!gotDisk);

    const toast = await toastContaining(cdp, "had changed since the last session", 15000);
    record(tag + ": a toast says the file had changed and the recovered edits were merged in", !!toast, String(toast));

    const dirtyAfter = await isDirty(cdp);
    record(tag + ": nothing has been saved yet — the merged tab stays dirty", !!dirtyAfter);

    const fileUnchanged = fs.readFileSync(filePath, "utf8") === diskTextBeforeRelaunch;
    record(tag + ": the file on disk is untouched by the restore (invariant #41)", fileUnchanged);
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseDraftFileDeleted(target, fixturesDir) {
  const tag = target.name + " draft crash-recovery: file deleted while down (unsaved copy)";
  const filePath = writeFixture(fixturesDir, "case-n-deleted-" + Date.now() + ".splitpage", "Deleted File Doc", [["a", "b"]]);
  const marker = "MARKER-DELETED-" + Date.now();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "draft-file-deleted-a", userDataDir, fixtures: [filePath] });
    await waitForRows(app.cdp, 20000);
    await addMarkerRow(app.cdp, marker);
    const write = await flushDraft(app.cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));
    await crashApp(app);
    app = null;

    fs.unlinkSync(filePath);

    app = await launchApp(target, { label: "draft-file-deleted-b", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    const gotMine = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the recovered work is opened as an unsaved copy", !!gotMine);
    const dirtyAfter = await isDirty(cdp);
    record(tag + ": the copy is dirty (unsaved)", !!dirtyAfter);
    const toast = await toastContaining(cdp, "isn't where it was", 15000);
    record(tag + ": the toast says the file is gone and it's open as an unsaved copy", !!toast, String(toast));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseQuitWithoutSavingDeletesDrafts(target, fixturesDir) {
  const tag = target.name + " draft: quit without saving discards every draft";
  const aPath = writeFixture(fixturesDir, "case-n-quit-a-" + Date.now() + ".splitpage", "Quit Discard A", [["a", "b"]]);
  const bPath = writeFixture(fixturesDir, "case-n-quit-b-" + Date.now() + ".splitpage", "Quit Discard B", [["c", "d"]]);
  const markerA = "MARKER-QUIT-A-" + Date.now();
  const markerB = "MARKER-QUIT-B-" + Date.now();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let cdpB = null;
  try {
    app = await launchApp(target, { label: "quit-discard-drafts", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm"] });
    await waitForRows(app.cdp, 20000);
    const tabAId = await tabIdOfTarget(app.cdp);

    const listing0 = await shell(app.cdp, "listTargets", {});
    const tabBId = listing0.windows.flatMap((w) => w.tabs.map((t) => t.tabId)).find((id) => id !== tabAId);
    cdpB = await connectTab(app, tabBId);
    await waitForRows(cdpB, 20000);

    await addMarkerRow(app.cdp, markerA);
    const writeA = await flushDraft(app.cdp);
    record(tag + ": tab A's flushed write lands", !!writeA && writeA.ok === true, JSON.stringify(writeA));
    await addMarkerRow(cdpB, markerB);
    const writeB = await flushDraft(cdpB);
    record(tag + ": tab B's flushed write lands", !!writeB && writeB.ok === true, JSON.stringify(writeB));

    const dirsBefore = readDraftDirs(userDataDir);
    record(tag + ": both draft folders exist before quit", !!dirsBefore[tabAId] && !!dirsBefore[tabBId], JSON.stringify(Object.keys(dirsBefore)));

    await fireEval(app.cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": quit with 'confirm' exits the process", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);

    const dirsAfter = readDraftDirs(userDataDir);
    record(tag + ": no tab folders remain after the discard", !dirsAfter[tabAId] && !dirsAfter[tabBId], JSON.stringify(Object.keys(dirsAfter)));

    const session = readSession(userDataDir);
    record(tag + ": session.json says 'clean-exit'", !!session && session.state === "clean-exit", JSON.stringify(session));
    const discarded = (session && session.discardedTabIds) || [];
    record(tag + ": both tabIds are recorded as discarded", discarded.indexOf(tabAId) !== -1 && discarded.indexOf(tabBId) !== -1, JSON.stringify(discarded));

    app = await launchApp(target, { label: "quit-discard-drafts-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    const listing1 = await pollNode(async () => {
      const l = await shell(app.cdp, "listTargets", {});
      const allTabs = l.windows.flatMap((w) => w.tabs);
      return allTabs.length === 2 ? l : null;
    }, 20000).catch(() => null);
    record(tag + ": relaunch reopens both file tabs", !!listing1, JSON.stringify(listing1));
    const allTabs1 = listing1 ? listing1.windows.flatMap((w) => w.tabs) : [];
    record(tag + ": neither reopened tab is dirty (no recovery)", allTabs1.length === 2 && allTabs1.every((t) => !t.dirty), JSON.stringify(allTabs1));
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseLeaveWithoutSavingDeletesOnlyThatDraft(target, fixturesDir) {
  const tag = target.name + " draft: closing one tab without saving discards only that draft";
  const aPath = writeFixture(fixturesDir, "case-n-leave-a-" + Date.now() + ".splitpage", "Leave Discard A", [["a", "b"]]);
  const bPath = writeFixture(fixturesDir, "case-n-leave-b-" + Date.now() + ".splitpage", "Leave Keep B", [["c", "d"]]);
  const markerA = "MARKER-LEAVE-A-" + Date.now();
  const markerB = "MARKER-LEAVE-B-" + Date.now();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let cdpB = null;
  try {
    app = await launchApp(target, { label: "leave-discard-one", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm"] });
    await waitForRows(app.cdp, 20000);
    const tabAId = await tabIdOfTarget(app.cdp);
    const listing0 = await shell(app.cdp, "listTargets", {});
    const tabBId = listing0.windows.flatMap((w) => w.tabs.map((t) => t.tabId)).find((id) => id !== tabAId);
    cdpB = await connectTab(app, tabBId);
    await waitForRows(cdpB, 20000);

    await addMarkerRow(app.cdp, markerA);
    await flushDraft(app.cdp);
    await addMarkerRow(cdpB, markerB);
    await flushDraft(cdpB);

    const dirsBefore = readDraftDirs(userDataDir);
    record(tag + ": both draft folders exist before closing A", !!dirsBefore[tabAId] && !!dirsBefore[tabBId], JSON.stringify(Object.keys(dirsBefore)));

    await fireEval(app.cdp, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const closed = await pollShellState(cdpB, (l) => {
      const allTabs = l.windows.flatMap((w) => w.tabs.map((t) => t.tabId));
      return allTabs.indexOf(tabAId) === -1 ? l : null;
    }, 15000).catch(() => null);
    record(tag + ": tab A closes", !!closed, closed ? "" : "tab A was still listed");

    const dirsAfterClose = readDraftDirs(userDataDir);
    record(tag + ": only A's draft folder is gone; B's survives", !dirsAfterClose[tabAId] && !!dirsAfterClose[tabBId], JSON.stringify(Object.keys(dirsAfterClose)));

    await crashApp(app);
    app = null;

    app = await launchApp(target, { label: "leave-discard-one-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const gotB = await waitForMarker(cdp, markerB, 20000);
    record(tag + ": relaunch recovers only B's unsaved work", !!gotB);
    const gotA = await markerPresent(cdp, markerA);
    record(tag + ": A's discarded work never comes back", !gotA);
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function tabsHolding(app, markers, timeoutMs) {
  const listing = await pollShellState(app.cdp, (l) => l.windows.flatMap((w) => w.tabs).length >= markers.length, 20000).catch(() => null);
  const ids = listing ? listing.windows.flatMap((w) => w.tabs.map((t) => t.tabId)) : [];
  const which = "(function(){ var s = window.__splitpageFormats && window.__splitpageFormats.state(); if (!s || !s.rows) return false; " +
    "var ms = " + JSON.stringify(markers) + "; for (var i = 0; i < ms.length; i++) { var m = ms[i]; " +
    "if (s.rows.some(function(r){ return (r.visualText || '').indexOf(m) !== -1; })) return m; } return false; })()";
  const out = {};
  for (const id of ids) {
    const cdp = await connectTab(app, id);
    const hit = await poll(cdp, which, timeoutMs || 15000).catch(() => false);
    if (hit && !out[hit]) out[hit] = { id, cdp };
    else { try { cdp.close(); } catch {} }
  }
  return out;
}

function closeHeld(held) {
  for (const k of Object.keys(held)) { try { held[k].cdp.close(); } catch {} }
}

async function caseMovedFileCloseTabKeepsCopy(target, fixturesDir) {
  const tag = target.name + " moved file: closing its clean tab asks first and keeps a copy (#258)";
  const marker = "MARKER-MOVED-TAB-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-258-moved-a-" + Date.now() + ".splitpage", "Moved Away A", [[marker, "x"]]);
  const markerB = "MARKER-STAYS-TAB-" + Date.now();
  const bPath = writeFixture(fixturesDir, "case-258-stays-b-" + Date.now() + ".splitpage", "Stays B", [[markerB, "d"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let found = {};
  try {
    app = await launchApp(target, { label: "moved-file-close-tab", userDataDir, fixtures: [aPath, bPath], dialogs: ["cancel", "confirm"] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    record(tag + ": tab A starts clean", !(await isDirty(cdpA)));

    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const asked = await waitForDialogAnswered(cdpB, seen0, 8000);
    record(tag + ": closing the tab whose file is gone asks first", !!asked);
    const stillThere = await pollShellState(cdpB, (l) => l.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId)), 3000).catch(() => null);
    record(tag + ": 'cancel' keeps tab A open", !!stillThere);

    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const closed = await pollShellState(cdpB, (l) => !l.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId)), 15000).catch(() => null);
    record(tag + ": 'confirm' closes tab A", !!closed);

    const dirs = readDraftDirs(userDataDir);
    const kept = dirs[tabAId] && dirs[tabAId].current;
    record(tag + ": tab A's draft is kept after the close, with its whole script",
      !!kept && JSON.stringify(kept.state || {}).indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));
    const session = readSession(userDataDir);
    record(tag + ": tab A is not recorded as discarded", !((session && session.discardedTabIds) || []).includes(tabAId), JSON.stringify(session));

    await fireEval(cdpB, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": quitting with tab B clean and its file in place exits", exited === true && app.proc.exitCode === 0,
      "exited=" + exited + " exitCode=" + app.proc.exitCode);
    closeHeld(held);
    held = {};
    app = null;

    app = await launchApp(target, { label: "moved-file-close-tab-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    found = await tabsHolding(app, [marker, markerB], 20000);
    const back = found[marker] && found[marker].cdp;
    record(tag + ": the relaunch brings tab A's script back beside tab B", !!back && !!found[markerB], JSON.stringify(Object.keys(found)));
    if (back) {
      record(tag + ": it is open as an unsaved copy", !!(await isDirty(back)));
      const toast = await toastContaining(back, "isn't where it was", 15000);
      record(tag + ": the toast says the file isn't where it was", !!toast, String(toast));
    }
  } finally {
    closeHeld(found);
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileQuitKeepsCopies(target, fixturesDir) {
  const tag = target.name + " moved file: quitting without saving keeps the drafts of tabs whose files are gone (#258)";
  const markerA = "MARKER-GONE-DIRTY-" + Date.now();
  const markerB = "MARKER-GONE-CLEAN-" + Date.now();
  const markerA0 = "MARKER-GONE-FIXTURE-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-258-quit-a-" + Date.now() + ".splitpage", "Deleted Dirty A", [[markerA0, "b"]]);
  const bPath = writeFixture(fixturesDir, "case-258-quit-b-" + Date.now() + ".splitpage", "Moved Clean B", [[markerB, "y"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let found = {};
  try {
    app = await launchApp(target, { label: "moved-file-quit", userDataDir, fixtures: [aPath, bPath], dialogs: ["cancel", "confirm"] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [markerA0, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[markerA0] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[markerA0] || !held[markerB]) return;
    const cdpA = held[markerA0].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[markerA0].id;
    const tabBId = held[markerB].id;

    await addMarkerRow(cdpA, markerA);
    await flushDraft(cdpA);
    fs.unlinkSync(aPath);
    fs.renameSync(bPath, path.join(movedDir, path.basename(bPath)));

    await fireEval(cdpA, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    await waitForDialogAnswered(cdpB, 0, 8000);
    record(tag + ": 'cancel' keeps the app running", app.proc.exitCode === null);

    await fireEval(cdpA, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": 'confirm' quits", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
    closeHeld(held);
    held = {};
    app = null;

    const dirs = readDraftDirs(userDataDir);
    const stateOf = (id) => JSON.stringify((dirs[id] && dirs[id].current && dirs[id].current.state) || {});
    record(tag + ": the dirty tab's draft (file deleted) is kept", stateOf(tabAId).indexOf(markerA) !== -1, JSON.stringify(Object.keys(dirs)));
    record(tag + ": the clean tab's script (file moved) is kept as a draft", stateOf(tabBId).indexOf(markerB) !== -1, JSON.stringify(Object.keys(dirs)));

    app = await launchApp(target, { label: "moved-file-quit-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    found = await tabsHolding(app, [markerA, markerB], 20000);
    for (const [name, marker] of [["the deleted file's unsaved edit", markerA], ["the moved file's script", markerB]]) {
      const cdp = found[marker] && found[marker].cdp;
      record(tag + ": the relaunch brings back " + name + " as an unsaved copy", !!cdp && !!(await isDirty(cdp)), JSON.stringify(Object.keys(found)));
    }
  } finally {
    closeHeld(found);
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileWindowCloseAsks(target, fixturesDir) {
  const tag = target.name + " moved file: closing the window of a clean tab whose file is gone asks first and keeps a copy (#258)";
  const marker = "MARKER-GONE-WINDOW-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-258-window-" + Date.now() + ".splitpage", "Window Moved", [[marker, "z"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let found = {};
  try {
    app = await launchApp(target, { label: "moved-file-window-close", userDataDir, fixtures: [aPath], dialogs: ["cancel", "confirm"] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker], 20000);
    record(tag + ": the file opens in a tab", !!held[marker], JSON.stringify(Object.keys(held)));
    if (!held[marker]) return;
    const cdp = held[marker].cdp;
    const tabId = held[marker].id;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    await waitForDialogAnswered(cdp, 0, 8000);
    record(tag + ": 'cancel' keeps the window open", app.proc.exitCode === null);

    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": 'confirm' closes the window and the app", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
    closeHeld(held);
    held = {};
    app = null;

    const dirs = readDraftDirs(userDataDir);
    record(tag + ": the tab's script is kept as a draft",
      JSON.stringify((dirs[tabId] && dirs[tabId].current && dirs[tabId].current.state) || {}).indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));

    app = await launchApp(target, { label: "moved-file-window-close-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    found = await tabsHolding(app, [marker], 20000);
    const back = found[marker] && found[marker].cdp;
    record(tag + ": the relaunch brings it back as an unsaved copy", !!back && !!(await isDirty(back)));
  } finally {
    closeHeld(found);
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileUnkeptCopyAsksOnTabClose(target, fixturesDir) {
  const tag = target.name + " moved file: closing a tab whose copy can't be kept asks again (#496)";
  const marker = "MARKER-UNKEPT-TAB-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-496-tab-a-" + Date.now() + ".splitpage", "Unkept Tab A", [[marker, "x"]]);
  const markerB = "MARKER-UNKEPT-STAYS-" + Date.now();
  const bPath = writeFixture(fixturesDir, "case-496-tab-b-" + Date.now() + ".splitpage", "Unkept Stays B", [[markerB, "d"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "unkept-copy-close-tab", userDataDir, fixtures: [aPath, bPath],
      dialogs: ["confirm", "cancel", "confirm"], env: { SPLITPAGE_TEST_DRAFT_FAIL: "EIO:1" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;

    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const askedAgain = await waitForDialogAnswered(cdpB, seen0 + 1, 10000);
    record(tag + ": when the copy fails to write, it asks again", !!askedAgain, "dialogs seen=" + (await dialogsSeen(cdpB)) + ", before=" + seen0);
    const listing = await shell(cdpB, "listTargets", {});
    record(tag + ": 'cancel' on the second question keeps tab A open",
      listing.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId)), JSON.stringify(listing));

    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const closed = await pollShellState(cdpB, (l) => !l.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId)), 15000).catch(() => null);
    record(tag + ": a second close whose copy is written closes tab A", !!closed);
    record(tag + ": that close asked only once", (await dialogsSeen(cdpB)) === seen0 + 3, "dialogs seen=" + (await dialogsSeen(cdpB)));
    const dirs = readDraftDirs(userDataDir);
    const kept = dirs[tabAId] && dirs[tabAId].current;
    record(tag + ": tab A's script is kept as a draft",
      !!kept && JSON.stringify(kept.state || {}).indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileUnkeptCopyAsksOnQuit(target, fixturesDir) {
  const tag = target.name + " moved file: quitting when a copy doesn't arrive in time asks again (#496)";
  const marker = "MARKER-UNKEPT-QUIT-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-496-quit-" + Date.now() + ".splitpage", "Unkept Quit", [[marker, "q"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, {
      label: "unkept-copy-quit", userDataDir, fixtures: [aPath],
      dialogs: ["confirm", "cancel", "confirm", "confirm"], env: { SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "4000" }
    });
    const cdp = app.cdp;
    // why: rows appear for the untitled start document before the file loads; a quit then has no file copy to keep
    const opened = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the file is open in the tab before the quit", !!opened);
    if (!opened) return;
    const tabId = await tabIdOfTarget(cdp);
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const askedAgain = await waitForDialogAnswered(cdp, seen0 + 1, 10000);
    record(tag + ": when the copy doesn't arrive in time, it asks again", !!askedAgain);
    await sleep(500);
    record(tag + ": 'cancel' on the second question keeps the app running", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
    const listing = await shell(cdp, "listTargets", {}).catch(() => null);
    record(tag + ": the tab is still open", !!listing && listing.windows.some((w) => w.tabs.some((t) => t.tabId === tabId)), JSON.stringify(listing));
    const lateCopy = await pollNode(async () => { const s = await draftStatusFor(cdp); return s && s.hasDraft; }, 10000).catch(() => false);
    record(tag + ": the late copy still lands while the tab stays open", !!lateCopy);
    const discard = await flushDraft(cdp);
    const after = await draftStatusFor(cdp);
    record(tag + ": once the tab stays open, its clean copy is no longer held, so a plain flush removes it",
      !!discard && discard.ok !== false && !!after && after.hasDraft === false, JSON.stringify(discard) + " " + JSON.stringify(after));

    await fireEval(cdp, "window.splitpageDesktop.__testRequestQuit()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": confirming quits", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
    app = null;
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileUnkeptCopyAsksOnWindowClose(target, fixturesDir) {
  const tag = target.name + " moved file: closing a window whose copy can't be kept asks again (#496)";
  const marker = "MARKER-UNKEPT-WINDOW-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-496-window-" + Date.now() + ".splitpage", "Unkept Window", [[marker, "w"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, {
      label: "unkept-copy-window-close", userDataDir, fixtures: [aPath],
      dialogs: ["confirm", "cancel", "confirm"], env: { SPLITPAGE_TEST_DRAFT_FAIL: "EIO:1" }
    });
    const cdp = app.cdp;
    // why: startup rows precede the file read; moving the file then can leave a blank tab with no copy to keep
    const opened = await waitForMarker(cdp, marker, 20000);
    record(tag + ": the file is open in the tab before the move and close", !!opened);
    if (!opened) return;
    const tabId = await tabIdOfTarget(cdp);
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const askedAgain = await waitForDialogAnswered(cdp, seen0 + 1, 10000);
    record(tag + ": when the copy fails to write, it asks again", !!askedAgain);
    await sleep(500);
    record(tag + ": 'cancel' on the second question keeps the window open", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);

    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": a second close whose copy is written closes the window and the app", exited === true && app.proc.exitCode === 0,
      "exited=" + exited + " exitCode=" + app.proc.exitCode);
    app = null;
    const dirs = readDraftDirs(userDataDir);
    record(tag + ": the tab's script is kept as a draft",
      JSON.stringify((dirs[tabId] && dirs[tabId].current && dirs[tabId].current.state) || {}).indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileTabAndWindowCloseTogether(target, fixturesDir) {
  const tag = target.name + " moved file: a tab close and a window close at once never lose the script (#505 B2)";
  const marker = "MARKER-TAB-AND-WINDOW-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-505-both-a-" + Date.now() + ".splitpage", "Both Closes A", [[marker, "t"]]);
  const markerB = "MARKER-TAB-AND-WINDOW-B-" + Date.now();
  const bPath = writeFixture(fixturesDir, "case-505-both-b-" + Date.now() + ".splitpage", "Both Closes B", [[markerB, "u"]]);
  const markerC = "MARKER-TAB-AND-WINDOW-C-" + Date.now();
  const cPath = writeFixture(fixturesDir, "case-505-both-c-" + Date.now() + ".splitpage", "Both Closes C", [[markerC, "c"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "tab-and-window-close", userDataDir, fixtures: [aPath, bPath, cPath],
      dialogs: ["confirm", "confirm", "cancel"], env: { SPLITPAGE_TEST_DRAFT_FAIL: "EIO:1" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB, markerC], 20000);
    record(tag + ": the three files open in their own tabs", !!held[marker] && !!held[markerB] && !!held[markerC], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB] || !held[markerC]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    const otherWindow = await shell(cdpB, "moveTabToWindow", { tabId: held[markerB].id, windowId: null });
    record(tag + ": tab B moves to a window of its own", !!otherWindow, String(otherWindow));
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "(function(){ window.splitpageDesktop.__testRequestCloseTab(); window.splitpageDesktop.__testRequestClose(); return true; })()", { awaitPromise: false });
    const windowGone = await pollShellState(cdpB, (l) => !l.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId)), 10000).catch(() => null);
    await sleep(1000);
    const seen = (await dialogsSeen(cdpB)) - seen0;
    const listing = await shell(cdpB, "listTargets", {}).catch(() => null);
    const stillOpen = !!listing && listing.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId));
    const dirs = readDraftDirs(userDataDir);
    const kept = JSON.stringify((dirs[tabAId] && dirs[tabAId].current && dirs[tabAId].current.state) || {}).indexOf(marker) !== -1;
    record(tag + ": once a question about tab A was answered 'cancel', its script is still open or kept as a draft",
      seen < 3 || stillOpen || kept,
      "questions=" + seen + " windowGone=" + !!windowGone + " stillOpen=" + stillOpen + " drafts=" + JSON.stringify(Object.keys(dirs)));
    record(tag + ": only one of the two closes asks about tab A", seen === 2, "questions=" + seen);
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseMovedFileWriterStoppedAsksAgain(target, fixturesDir) {
  const tag = target.name + " moved file: a tab whose writer stopped without a copy is asked about again (#505 S2)";
  const marker = "MARKER-WRITER-STOPPED-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-505-stopped-" + Date.now() + ".splitpage", "Writer Stopped", [[marker, "v"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, { label: "writer-stopped", userDataDir, fixtures: [aPath], dialogs: ["confirm", "cancel", "confirm", "cancel"] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker], 20000);
    record(tag + ": the file opens in a tab", !!held[marker], JSON.stringify(Object.keys(held)));
    if (!held[marker]) return;
    const cdp = held[marker].cdp;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));
    await evalPage(cdp, "(function(){ var real = JSON.stringify; window.__realStringify = real; " +
      "JSON.stringify = function (v) { if (v && Array.isArray(v.rows) && Object.prototype.hasOwnProperty.call(v, 'title')) throw new RangeError('test: too large'); " +
      "return real.apply(JSON, arguments); }; return true; })()");

    const seen0 = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    await waitForDialogAnswered(cdp, seen0 + 1, 10000);
    await sleep(500);
    const status = await evalPage(cdp, "(function(){ JSON.stringify = window.__realStringify; return window.__desktopTest.drafts.status(); })()");
    record(tag + ": a copy that can't be built stops the page's draft writer, and the window stays", !!status && status.stopped === true && app.proc.exitCode === null,
      JSON.stringify(status) + " exitCode=" + app.proc.exitCode);

    const answer = await evalPage(cdp, "window.__desktopTest.drafts.flushNow()");
    record(tag + ": a flush now answers the stop's failure with nothing on disk",
      !!answer && answer.ok === false && answer.code === "TOO_LARGE" && !(await draftStatusFor(cdp)).hasDraft, JSON.stringify(answer));

    const seen1 = await dialogsSeen(cdp);
    await fireEval(cdp, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const askedAgain = await waitForDialogAnswered(cdp, seen1 + 1, 10000);
    record(tag + ": closing again asks a second time, since no copy is on disk", !!askedAgain, "dialogs seen=" + (await dialogsSeen(cdp).catch(() => "?")) + ", before=" + seen1);
    await sleep(500);
    record(tag + ": 'cancel' keeps the window open", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseSessionEndFlushesDirtyTabFirst(target, fixturesDir) {
  const tag = target.name + " session end: a dirty file tab is flushed before the file check (#505 S1)";
  const marker0 = "MARKER-SESSION-END-SLOW-" + Date.now();
  const marker = "MARKER-SESSION-END-EDIT-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-505-slow-" + Date.now() + ".splitpage", "Session End Slow Check", [[marker0, "w"]]);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "session-end-slow-check", userDataDir, fixtures: [aPath], env: { SPLITPAGE_TEST_CLOSE_STAT_DELAY_MS: "5000" } });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;
    const tabId = await tabIdOfTarget(cdp);
    await evalPage(cdp, "window.__desktopTest.drafts.setTiming({ idle: 60000, max: 60000 }); true", { awaitPromise: false });
    await addMarkerRow(cdp, marker);
    const dirty = await pollShellState(cdp, (l) => l.windows.some((w) => w.tabs.some((t) => t.tabId === tabId && t.dirty)), 5000).catch(() => null);
    record(tag + ": main sees the tab as dirty", !!dirty);
    const before = readDraftDirs(userDataDir);
    record(tag + ": no draft yet", !before[tabId]);
    await shell(cdp, "sessionEnd", {});
    const landed = await pollNode(() => {
      const dirs = readDraftDirs(userDataDir);
      return JSON.stringify((dirs[tabId] && dirs[tabId].current && dirs[tabId].current.state) || {}).indexOf(marker) !== -1;
    }, 700, 50).catch(() => false);
    record(tag + ": the edit reaches a draft well inside the file check's one second", !!landed);
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseSessionEndKeepsGoneFileCopy(target, fixturesDir) {
  const tag = target.name + " session end: a clean tab whose file is gone keeps a copy, nothing asked or discarded (#492)";
  const marker = "MARKER-SESSION-END-GONE-" + Date.now();
  const aPath = writeFixture(fixturesDir, "case-492-gone-" + Date.now() + ".splitpage", "Session End Gone", [[marker, "s"]]);
  const markerB = "MARKER-SESSION-END-UNTITLED-" + Date.now();
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let found = {};
  let cdpB = null;
  try {
    app = await launchApp(target, { label: "session-end-gone", userDataDir, fixtures: [aPath] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker], 20000);
    record(tag + ": the file opens in a tab", !!held[marker], JSON.stringify(Object.keys(held)));
    if (!held[marker]) return;
    const cdpA = held[marker].cdp;
    const tabAId = held[marker].id;

    const tabBId = await shell(cdpA, "createTab", {});
    cdpB = await connectTab(app, tabBId);
    await waitForRows(cdpB, 20000);
    await addMarkerRow(cdpB, markerB);
    await flushDraft(cdpB);
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpA);
    await shell(cdpA, "sessionEnd", {});
    const stateOf = (id) => {
      const dirs = readDraftDirs(userDataDir);
      return JSON.stringify((dirs[id] && dirs[id].current && dirs[id].current.state) || {});
    };
    const keptA = await pollNode(() => stateOf(tabAId).indexOf(marker) !== -1, 8000).catch(() => false);
    record(tag + ": the clean tab whose file is gone gets a draft", !!keptA, JSON.stringify(Object.keys(readDraftDirs(userDataDir))));
    record(tag + ": nothing is asked", (await dialogsSeen(cdpA)) === seen0, "dialogs seen=" + (await dialogsSeen(cdpA)) + ", before=" + seen0);
    const plain = await flushDraft(cdpA);
    record(tag + ": a later plain flush of that clean tab can't remove the copy", !!plain && plain.ok === false && plain.code === "HELD", JSON.stringify(plain));
    await sleep(1000);
    record(tag + ": the untitled tab's draft is still there", stateOf(tabBId).indexOf(markerB) !== -1);
    record(tag + ": the kept copy is still there a second later", stateOf(tabAId).indexOf(marker) !== -1);

    closeHeld(held);
    held = {};
    try { cdpB.close(); } catch {}
    cdpB = null;
    await crashApp(app);
    app = null;

    app = await launchApp(target, { label: "session-end-gone-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    for (const [name, m] of [["the untitled tab's edit", markerB], ["the moved file's script", marker]]) {
      closeHeld(found);
      found = await tabsHolding(app, [m], 8000);
      const cdp = found[m] && found[m].cdp;
      record(tag + ": the relaunch brings back " + name + " as an unsaved copy", !!cdp && !!(await isDirty(cdp)), JSON.stringify(Object.keys(found)));
    }
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    closeHeld(found);
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

function dialogsPast(cdp, before, timeoutMs) {
  return poll(cdp, "window.splitpageDesktop.getSessionInfo().then(function(i){ return i && i.testDialogsSeen > " + before + "; })", timeoutMs || 10000, 40)
    .catch(() => false);
}

function tabListed(listing, tabId) {
  return !!listing && listing.windows.some((w) => w.tabs.some((t) => t.tabId === tabId));
}

async function caseCloseBackOffReleasesCopy(target, fixturesDir, other) {
  const tag = target.name + " close check: a tab close that backs off for a " + other + " stops holding its copy once the " + other + " is cancelled (#507)";
  const stamp = Date.now();
  const marker = "MARKER-507-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-507-a-" + stamp + ".splitpage", "Back Off A", [[marker, "a"]]);
  const markerB = "MARKER-507-B-" + stamp;
  const bPath = writeFixture(fixturesDir, "case-507-b-" + stamp + ".splitpage", "Back Off B", [[markerB, "b"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "close-back-off-" + other.replace(/\W+/g, "-"), userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm", "cancel"],
      env: { SPLITPAGE_TEST_CLOSE_STAT_DELAY_MS: "3000", SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "1300" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const confirmed = await dialogsPast(cdpB, seen0, 10000);
    await sleep(750);
    const request = other === "quit" ? "__testRequestQuit" : "__testRequestClose";
    await fireEval(cdpB, "window.splitpageDesktop." + request + "()", { awaitPromise: false });
    record(tag + ": the tab close asks about tab A and is answered 'close'", !!confirmed);
    const cancelled = await dialogsPast(cdpB, seen0 + 1, 10000);
    record(tag + ": the " + other + " asks too and is answered 'stay'", !!cancelled, "dialogs seen=" + (await dialogsSeen(cdpB).catch(() => "?")) + ", before=" + seen0);
    await sleep(800);
    record(tag + ": the app keeps running", app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
    const listing = await shell(cdpB, "listTargets", {}).catch(() => null);
    record(tag + ": tab A is still open", tabListed(listing, tabAId), JSON.stringify(listing));
    const copy = await pollNode(async () => { const s = await draftStatusFor(cdpA); return s && s.hasDraft; }, 10000).catch(() => false);
    record(tag + ": the tab close's copy of tab A landed", !!copy);
    const plain = await flushDraft(cdpA);
    const after = await draftStatusFor(cdpA);
    record(tag + ": tab A no longer holds that copy, so a plain flush removes it",
      !!plain && plain.ok !== false && !!after && after.hasDraft === false, JSON.stringify(plain) + " " + JSON.stringify(after));
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseCloseBackOffKeepsSessionEndHold(target, fixturesDir) {
  const tag = target.name + " close check: a tab close that backs off for a session end leaves the session end's copy held (#507)";
  const stamp = Date.now();
  const marker = "MARKER-507-SE-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-507-se-a-" + stamp + ".splitpage", "Session End Back Off A", [[marker, "a"]]);
  const markerB = "MARKER-507-SE-B-" + stamp;
  const bPath = writeFixture(fixturesDir, "case-507-se-b-" + stamp + ".splitpage", "Session End Back Off B", [[markerB, "b"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "close-back-off-session-end", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm"],
      env: { SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "1200" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "window.splitpageDesktop.__testRequestCloseTab()", { awaitPromise: false });
    const confirmed = await dialogsPast(cdpB, seen0, 10000);
    await shell(cdpB, "sessionEnd", {});
    record(tag + ": the tab close asks about tab A and is answered 'close'", !!confirmed);
    await sleep(2500);
    const listing = await shell(cdpB, "listTargets", {}).catch(() => null);
    record(tag + ": tab A is still open after the session end", tabListed(listing, tabAId), JSON.stringify(listing));
    const copy = await pollNode(async () => { const s = await draftStatusFor(cdpA); return s && s.hasDraft; }, 10000).catch(() => false);
    record(tag + ": tab A's copy is on disk", !!copy);
    const plain = await flushDraft(cdpA);
    record(tag + ": a later plain flush still can't remove it", !!plain && plain.ok === false && plain.code === "HELD", JSON.stringify(plain));
  } finally {
    closeHeld(held);
    if (app) await crashApp(app);
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseHeldCopySurvivesPlainFlush(target, fixturesDir) {
  const tag = target.name + " close check: a plain flush while a window close waits on another tab's copy can't remove the copy already kept (#498)";
  const stamp = Date.now();
  const marker = "MARKER-498-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-498-a-" + stamp + ".splitpage", "Held Copy A", [[marker, "a"]]);
  const markerB = "MARKER-498-B-" + stamp;
  const bPath = writeFixture(fixturesDir, "case-498-b-" + stamp + ".splitpage", "Slow Copy B", [[markerB, "b"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, { label: "held-copy-plain-flush", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm"] });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));
    fs.renameSync(bPath, path.join(movedDir, path.basename(bPath)));
    await evalPage(cdpB, "(function(){ var real = JSON.stringify; var spun = false; " +
      "JSON.stringify = function (v) { if (!spun && v && Array.isArray(v.rows) && Object.prototype.hasOwnProperty.call(v, 'title')) { spun = true; var until = Date.now() + 1000; while (Date.now() < until) {} } " +
      "return real.apply(JSON, arguments); }; return true; })()");

    await fireEval(cdpA, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const keptA = await pollNode(async () => { const s = await draftStatusFor(cdpA); return s && s.hasDraft; }, 8000, 30).catch(() => false);
    const plain = keptA ? await flushDraft(cdpA).catch((e) => ({ error: String(e) })) : null;
    record(tag + ": tab A's copy lands while tab B's is still being made", !!keptA && app.proc.exitCode === null, "exitCode=" + app.proc.exitCode);
    record(tag + ": a plain flush of tab A then is refused as held", !!plain && plain.ok === false && plain.code === "HELD", JSON.stringify(plain));
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": the window closes and the app exits", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
    closeHeld(held);
    held = {};
    app = null;
    const dirs = readDraftDirs(userDataDir);
    const stateOf = (id) => JSON.stringify((dirs[id] && dirs[id].current && dirs[id].current.state) || {});
    record(tag + ": tab A's script is still kept as a draft", stateOf(tabAId).indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseTabsMovedOutDuringWindowClose(target, fixturesDir) {
  const tag = target.name + " close check: tabs moved to another window during a window close's check stay as they were (#509)";
  const stamp = Date.now();
  const marker = "MARKER-509-MOVE-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-509-move-a-" + stamp + ".splitpage", "Moved Out A", [[marker, "a"]]);
  const markerB = "MARKER-509-MOVE-B-" + stamp;
  const bPath = writeFixture(fixturesDir, "case-509-move-b-" + stamp + ".splitpage", "Stays Behind B", [[markerB, "b"]]);
  const markerC = "MARKER-509-MOVE-C-" + stamp;
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let cdpC = null;
  try {
    app = await launchApp(target, {
      label: "tabs-moved-out-during-check", userDataDir, fixtures: [aPath, bPath], dialogs: ["confirm"],
      env: { SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "1000" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    const tabBId = held[markerB].id;
    const tabCId = await shell(cdpB, "createTab", {});
    cdpC = await connectTab(app, tabCId);
    await waitForRows(cdpC, 20000);
    await addMarkerRow(cdpC, markerC);
    await flushDraft(cdpC);
    const draftC = await draftStatusFor(cdpC);
    record(tag + ": tab C has an unsaved edit with a draft", !!draftC && draftC.hasDraft === true, JSON.stringify(draftC));
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpB, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const confirmed = await dialogsPast(cdpB, seen0, 10000);
    const w2 = await shell(cdpB, "moveTabToWindow", { tabId: tabAId, windowId: null });
    const movedC = w2 ? await shell(cdpB, "moveTabToWindow", { tabId: tabCId, windowId: w2 }) : false;
    record(tag + ": the window close asks, is answered 'close', and tabs A and C move to a new window while A's copy is written",
      !!confirmed && !!w2 && !!movedC, "w2=" + w2 + " movedC=" + movedC);
    const leftB = await pollShellState(cdpA, (l) => !l.windows.some((w) => w.tabs.some((t) => t.tabId === tabBId)), 15000).catch(() => null);
    record(tag + ": the closed window takes tab B with it", !!leftB);
    record(tag + ": the app keeps running with tabs A and C open", app.proc.exitCode === null && tabListed(leftB, tabAId) && tabListed(leftB, tabCId),
      "exitCode=" + app.proc.exitCode + " " + JSON.stringify(leftB));
    const afterC = await draftStatusFor(cdpC);
    record(tag + ": tab C's draft was not discarded by the close", !!afterC && afterC.hasDraft === true && !afterC.tombstoned, JSON.stringify(afterC));
    const wantIds = JSON.stringify([tabAId, tabCId].sort());
    const layout = await pollNode(async () => {
      const s = readDesktopStateFile(userDataDir);
      const only = s && Array.isArray(s.windows) && s.windows.length === 1 ? s.windows[0] : null;
      return only && only.windowId === w2 && JSON.stringify(only.tabs.map((t) => t.tabId).sort()) === wantIds ? s : null;
    }, 10000).catch(() => null);
    record(tag + ": the saved layout is still written after the close: one window, the new one, holding tabs A and C (#531)",
      !!layout, JSON.stringify(readDesktopStateFile(userDataDir)));
    const copy = await pollNode(async () => { const s = await draftStatusFor(cdpA); return s && s.hasDraft; }, 10000).catch(() => false);
    record(tag + ": tab A's copy landed", !!copy);
    const plain = await flushDraft(cdpA);
    const afterA = await draftStatusFor(cdpA);
    record(tag + ": tab A no longer holds that copy, so a plain flush removes it",
      !!plain && plain.ok !== false && !!afterA && afterA.hasDraft === false, JSON.stringify(plain) + " " + JSON.stringify(afterA));
  } finally {
    if (cdpC) { try { cdpC.close(); } catch {} }
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseCloseCheckFailureAsksAgain(target, fixturesDir, how) {
  const tag = target.name + " close check: when the " + how + "'s check fails, nothing closes and the next " + how + " asks again (#508)";
  const stamp = Date.now();
  const marker = "MARKER-508-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-508-a-" + stamp + ".splitpage", "Check Fails A", [[marker, "a"]]);
  const markerB = "MARKER-508-B-" + stamp;
  const bPath = writeFixture(fixturesDir, "case-508-b-" + stamp + ".splitpage", "Check Fails B", [[markerB, "b"]]);
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  try {
    app = await launchApp(target, {
      label: "close-check-fails-" + how.replace(/\W+/g, "-"), userDataDir, fixtures: [aPath, bPath], dialogs: ["throw", "cancel"]
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker, markerB], 20000);
    record(tag + ": both files open in their own tabs", !!held[marker] && !!held[markerB], JSON.stringify(Object.keys(held)));
    if (!held[marker] || !held[markerB]) return;
    const cdpA = held[marker].cdp;
    const cdpB = held[markerB].cdp;
    const tabAId = held[marker].id;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));
    const request = how === "quit" ? "__testRequestQuit" : how === "tab close" ? "__testRequestCloseTab" : "__testRequestClose";

    const seen0 = await dialogsSeen(cdpB);
    await fireEval(cdpA, "window.splitpageDesktop." + request + "()", { awaitPromise: false });
    const failed = await dialogsPast(cdpB, seen0, 10000);
    await sleep(800);
    const listing = await shell(cdpB, "listTargets", {}).catch(() => null);
    record(tag + ": the check reaches the question, which fails, and tab A stays open",
      !!failed && app.proc.exitCode === null && tabListed(listing, tabAId), "exitCode=" + app.proc.exitCode + " " + JSON.stringify(listing));
    record(tag + ": the failure is reported", app.getStderr().indexOf("[splitpage] close check failed") !== -1, app.getStderr().slice(-600));

    await fireEval(cdpA, "window.splitpageDesktop." + request + "()", { awaitPromise: false });
    const askedAgain = await dialogsPast(cdpB, seen0 + 1, 10000);
    record(tag + ": the next " + how + " asks again", !!askedAgain, "dialogs seen=" + (await dialogsSeen(cdpB).catch(() => "?")) + ", before=" + seen0);
    await sleep(800);
    const after = await shell(cdpB, "listTargets", {}).catch(() => null);
    record(tag + ": 'stay' keeps tab A open", app.proc.exitCode === null && tabListed(after, tabAId), "exitCode=" + app.proc.exitCode + " " + JSON.stringify(after));
  } finally {
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_FILE_GONE }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseTabOpenedDuringCloseCheck(target, fixturesDir, how) {
  const tag = target.name + " close check: a tab opened during a " + how + "'s file check is asked about before it closes (#509)";
  const stamp = Date.now();
  const marker = "MARKER-509-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-509-a-" + stamp + ".splitpage", "Opened During Check A", [[marker, "a"]]);
  const markerC = "MARKER-509-C-" + stamp;
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let cdpC = null;
  try {
    app = await launchApp(target, {
      label: "tab-opened-during-check-" + how.replace(/\W+/g, "-"), userDataDir, fixtures: [aPath], dialogs: ["confirm", "confirm"],
      // why: The file check gives up after 1 s, so the copy write keeps the check open; past the 1.5 s flush budget
      // the copy counts as not kept and the original tab is asked about twice (#1488).
      env: { SPLITPAGE_TEST_CLOSE_STAT_DELAY_MS: "3000", SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "700" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker], 20000);
    record(tag + ": the file opens in a tab", !!held[marker], JSON.stringify(Object.keys(held)));
    if (!held[marker]) return;
    const cdpA = held[marker].cdp;
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const request = how === "quit" ? "__testRequestQuit" : "__testRequestClose";
    await fireEval(cdpA, "window.splitpageDesktop." + request + "()", { awaitPromise: false });
    const started = Date.now();
    const tabCId = await shell(cdpA, "createTab", {});
    cdpC = await connectTab(app, tabCId);
    await waitForRows(cdpC, 20000);
    const edited = await editLastCell(cdpC, markerC);
    const dirtyC = await pollShellState(cdpA, (l) => l.windows.some((w) => w.tabs.some((t) => t.tabId === tabCId && t.dirty)), 4000).catch(() => null);
    const took = Date.now() - started;
    const askedBeforeEdit = questionsAsked(app);
    const checkStillBeforeC = askedBeforeEdit.every((ids) => Array.isArray(ids) && !ids.includes(tabCId));
    record(tag + ": a new tab gets an unsaved edit while the check still runs", !!edited && !!dirtyC && took < 1800 && checkStillBeforeC &&
      app.proc.exitCode === null, "took " + took + " ms, questions so far " + JSON.stringify(askedBeforeEdit));

    const exited = await waitForExit(app.proc, 30000);
    const exitedCleanly = exited === true && app.proc.exitCode === 0;
    const session = readSession(userDataDir);
    const newTabDiscarded = ((session && session.discardedTabIds) || []).includes(tabCId);
    const promptTrace = exitedCleanly && newTabDiscarded ? "" : " " + JSON.stringify({
      originalTabId: held[marker].id,
      newTabId: tabCId,
      questions: app.getStderr().split(/\r?\n/).filter(line => line.startsWith("[splitpage] test question "))
    });
    record(tag + ": answering 'close' to exactly two questions closes and the app exits", exitedCleanly,
      "exited=" + exited + " exitCode=" + app.proc.exitCode + (exitedCleanly ? "" : promptTrace));
    try { cdpC.close(); } catch {}
    cdpC = null;
    closeHeld(held);
    held = {};
    if (exited) app = null;
    record(tag + ": the second question was about the new tab, whose edit is discarded as answered",
      newTabDiscarded, JSON.stringify(session) + (newTabDiscarded ? "" : promptTrace));
  } finally {
    if (cdpC) { try { cdpC.close(); } catch {} }
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

function questionsAsked(app) {
  const out = [];
  const re = /\[splitpage\] test question \([^)]*\): (\[[^\n]*\])/g;
  const text = app.getStderr() || "";
  for (let m = re.exec(text); m; m = re.exec(text)) {
    try { out.push(JSON.parse(m[1])); } catch { out.push(m[1]); }
  }
  return out;
}

async function caseTabEditedDuringCloseCheck(target, fixturesDir, how) {
  const leave = how === "quit";
  const tag = target.name + " close check: a tab edited while a " + how + " waits for a kept copy is asked about again, and " +
    (leave ? "'close' discards it as answered" : "'stay' keeps it") + " (#532)";
  const stamp = Date.now();
  const marker = "MARKER-532-A-" + stamp;
  const aPath = writeFixture(fixturesDir, "case-532-a-" + stamp + ".splitpage", "Edited During Check A", [[marker, "a"]]);
  const markerB = "MARKER-532-B-" + stamp;
  const movedDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-moved-"));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  let held = {};
  let cdpB = null;
  try {
    app = await launchApp(target, {
      label: "tab-edited-during-check-" + how.replace(/\W+/g, "-"), userDataDir, fixtures: [aPath],
      dialogs: leave ? ["confirm", "confirm"] : ["confirm", "cancel"],
      env: { SPLITPAGE_TEST_DRAFT_WRITE_DELAY_MS: "1100" }
    });
    await waitForRows(app.cdp, 20000);
    held = await tabsHolding(app, [marker], 20000);
    record(tag + ": the file opens in a tab", !!held[marker], JSON.stringify(Object.keys(held)));
    if (!held[marker]) return;
    const cdpA = held[marker].cdp;
    const tabAId = held[marker].id;
    const tabBId = await shell(cdpA, "createTab", {});
    cdpB = await connectTab(app, tabBId);
    await waitForRows(cdpB, 20000);
    const sameWindowClean = (l) => l.windows.some((w) => w.tabs.some((t) => t.tabId === tabAId) && w.tabs.some((t) => t.tabId === tabBId && !t.dirty));
    const before = await pollShellState(cdpA, sameWindowClean, 5000).catch(() => null);
    record(tag + ": an untitled tab B opens clean in the same window", !!before, JSON.stringify(before));
    fs.renameSync(aPath, path.join(movedDir, path.basename(aPath)));

    const seen0 = await dialogsSeen(cdpB);
    const request = leave ? "__testRequestQuit" : "__testRequestClose";
    await fireEval(cdpA, "window.splitpageDesktop." + request + "()", { awaitPromise: false });
    const answered = await dialogsPast(cdpB, seen0, 10000);
    const started = Date.now();
    const edited = answered ? await editLastCell(cdpB, markerB) : false;
    const dirtyB = edited ? await pollShellState(cdpB, (l) => l.windows.some((w) => w.tabs.some((t) => t.tabId === tabBId && t.dirty)), 3000).catch(() => null) : null;
    const took = Date.now() - started;
    record(tag + ": tab B gets an unsaved edit after the first question, while tab A's copy is still being written",
      !!answered && !!dirtyB && took < 900, "answered=" + answered + " edited=" + edited + " took " + took + " ms");

    if (leave) {
      const exited = await waitForExit(app.proc, 30000);
      record(tag + ": answering 'close' to both questions quits", exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
      record(tag + ": exactly two questions, the first about tab A, the second about tab B", JSON.stringify(questionsAsked(app)) === JSON.stringify([[tabAId], [tabBId]]),
        JSON.stringify(questionsAsked(app)) + " A=" + tabAId + " B=" + tabBId);
      try { cdpB.close(); } catch {}
      cdpB = null;
      closeHeld(held);
      held = {};
      app = null;
      const session = readSession(userDataDir);
      record(tag + ": tab B's edit is discarded as the user answered", ((session && session.discardedTabIds) || []).includes(tabBId), JSON.stringify(session));
      const dirs = readDraftDirs(userDataDir);
      const stateA = JSON.stringify((dirs[tabAId] && dirs[tabAId].current && dirs[tabAId].current.state) || {});
      record(tag + ": tab A's copy is still kept as a draft", stateA.indexOf(marker) !== -1, JSON.stringify(Object.keys(dirs)));
      return;
    }

    const asked = await pollNode(async () => (questionsAsked(app).length >= 2 ? questionsAsked(app) : null), 8000).catch(() => questionsAsked(app));
    await sleep(800);
    record(tag + ": exactly two questions, the first about tab A, the second about tab B", JSON.stringify(questionsAsked(app)) === JSON.stringify([[tabAId], [tabBId]]),
      JSON.stringify(asked) + " then " + JSON.stringify(questionsAsked(app)) + " A=" + tabAId + " B=" + tabBId);
    const listing = await shell(cdpB, "listTargets", {}).catch(() => null);
    record(tag + ": 'stay' keeps the app running with tabs A and B open", app.proc.exitCode === null && tabListed(listing, tabAId) && tabListed(listing, tabBId),
      "exitCode=" + app.proc.exitCode + " " + JSON.stringify(listing));
    await flushDraft(cdpB).catch(() => null);
    const draftB = await draftStatusFor(cdpB).catch(() => null);
    record(tag + ": tab B's edit is still in its draft", !!draftB && draftB.hasDraft === true && !draftB.tombstoned && await markerPresent(cdpB, markerB).catch(() => false),
      JSON.stringify(draftB));
  } finally {
    if (cdpB) { try { cdpB.close(); } catch {} }
    closeHeld(held);
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
    rmrf(movedDir);
  }
}

async function caseDraftCrashMidWrite(target) {
  const tag = target.name + " draft: power-cut mid-write keeps the FIRST generation, no leftover .tmp-*";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const markerGen1 = "MARKER-MIDWRITE-GEN1-" + Date.now();
  const markerGen2 = "MARKER-MIDWRITE-GEN2-" + Date.now();
  let app = null;
  try {
    app = await launchApp(target, {
      label: "draft-mid-write-kill", userDataDir,
      env: { SPLITPAGE_TEST_DRAFT_KILL_BEFORE_RENAME: "2" }
    });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    const cdp = app.cdp;

    await addMarkerRow(cdp, markerGen1);
    await flushDraft(cdp);

    const tabDir = path.join(userDataDir, "drafts", tabId);
    const gen1 = fs.existsSync(tabDir) ? fs.readdirSync(tabDir) : [];
    record(tag + ": the first write lands normally", gen1.indexOf("current.draft") !== -1, JSON.stringify(gen1));

    await editLastCell(cdp, markerGen2);
    await fireEval(cdp, "window.__desktopTest.drafts.flushNow()", { awaitPromise: false });

    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": the SIGKILL actually ends the process", exited === true);

    app = await launchApp(target, { label: "draft-mid-write-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp2 = app.cdp;

    const gotGen1 = await waitForMarker(cdp2, markerGen1, 20000);
    record(tag + ": the first (fully-written) generation is restored", !!gotGen1);
    const gotGen2 = await markerPresent(cdp2, markerGen2);
    record(tag + ": the second (mid-write, never renamed) write never lands", !gotGen2);

    const tabDirAfter = path.join(userDataDir, "drafts", tabId);
    const entries = fs.existsSync(tabDirAfter) ? fs.readdirSync(tabDirAfter) : [];
    const leftoverTmp = entries.filter((n) => n.indexOf(".tmp-") === 0);
    record(tag + ": no leftover .tmp-* file (init()'s own sweep)", leftoverTmp.length === 0, JSON.stringify(entries));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseDraftCorrupt(target) {
  const tag = target.name + " draft: both generations corrupt -> quarantined, seed boot, a toast";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  let app = null;
  try {
    app = await launchApp(target, { label: "draft-corrupt-a", userDataDir });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    const cdp = app.cdp;

    await addMarkerRow(cdp, "MARKER-CORRUPT-1");
    await flushDraft(cdp);
    await editLastCell(cdp, "MARKER-CORRUPT-2");
    await flushDraft(cdp);

    await crashApp(app);
    app = null;

    const tabDir = path.join(userDataDir, "drafts", tabId);
    for (const name of ["current.draft", "previous.draft"]) {
      const p = path.join(tabDir, name);
      if (fs.existsSync(p)) fs.writeFileSync(p, "not json at all { garbled", "utf8");
    }

    app = await launchApp(target, { label: "draft-corrupt-b", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp2 = app.cdp;

    const rowsCount = await evalPage(cdp2, "document.querySelectorAll('#rows > *').length");
    record(tag + ": the tab seed-boots a fresh document rather than staying blocked", typeof rowsCount === "number", "rows=" + rowsCount);

    const toast = await toastContaining(cdp2, "couldn't be read", 15000);
    record(tag + ": a toast says the recovered changes couldn't be read and were kept", !!toast, String(toast));

    const status = await draftStatusFor(cdp2);
    record(tag + ": the hold stays — a 'failed' restore keeps the tab counted as unsaved", !!status && status.held === true, JSON.stringify(status));

    const corruptDir = path.join(userDataDir, "drafts", "corrupt");
    const quarantined = fs.existsSync(corruptDir)
      ? fs.readdirSync(corruptDir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.indexOf(tabId) === 0)
      : [];
    record(tag + ": corrupt/ holds a quarantined folder for this tab", quarantined.length === 1, JSON.stringify(quarantined.map((e) => e.name)));
    if (quarantined.length === 1) {
      const held = fs.readdirSync(path.join(corruptDir, quarantined[0].name));
      record(tag + ": the quarantined folder holds both bad generations",
        held.indexOf("current.draft") !== -1 && held.indexOf("previous.draft") !== -1, JSON.stringify(held));
    }
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseDraftDiskFull(target) {
  const tag = target.name + " draft: ENOSPC pauses writes, exactly one sticky toast, then resumes";
  let app = null;
  try {
    app = await launchApp(target, {
      label: "draft-disk-full", env: { SPLITPAGE_TEST_DRAFT_FAIL: "ENOSPC:3" }
    });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    await evalPage(cdp, "window.__desktopTest.drafts.setTiming({ backoffMin: 600, backoffMax: 1500 }); true", { awaitPromise: false });

    await addMarkerRow(cdp, "MARKER-DISKFULL");

    const pausedToast = await toastContaining(cdp, "Crash recovery is paused — this disk is full", 8000);
    record(tag + ": a sticky 'paused — disk is full' toast appears", !!pausedToast, String(pausedToast));

    const stickyCount = await evalPage(cdp, "document.querySelectorAll('.toast.warn.is-sticky').length");
    record(tag + ": exactly one sticky paused toast is on screen", stickyCount === 1, "count=" + stickyCount);

    const status1 = await draftStatusFor(cdp);
    record(tag + ": at least one ENOSPC refusal was counted as a real failure", !!status1 && status1.failures >= 1, JSON.stringify(status1));

    const workingToast = await toastContaining(cdp, "Crash recovery is working again", 15000);
    record(tag + ": recovery resumes once the injected failures run out", !!workingToast, String(workingToast));

    const stickyGone = await poll(cdp, "document.querySelectorAll('.toast.warn.is-sticky').length === 0", 8000).catch(() => false);
    record(tag + ": the sticky paused toast is withdrawn once recovery resumes", !!stickyGone);
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
  }
}

async function caseDraftForgedFileId(target) {
  const tag = target.name + " draft: forged fileId with no registered path opens as an untitled copy";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const marker = "MARKER-FORGED-" + Date.now();
  let app = null;
  try {
    app = await launchApp(target, { label: "draft-forged-fileid-a", userDataDir });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    const cdp = app.cdp;

    const payload = {
      seq: 1, editSeq: 1, title: "Forged File", docId: null, docIdWrittenOut: false,
      schema: 2, originKind: "file", fileId: "deadbeef", fileKind: "splitpage",
      importName: null, baseLastModified: null, baseSize: null, server: null,
      stateJson: JSON.stringify({ title: "Forged File", rows: [{ id: "r1", visualText: marker, audioText: "", status: "todo" }] }),
      baseJson: JSON.stringify({ title: "Forged File", rows: [] })
    };
    const write = await evalPage(cdp, "window.splitpageDesktop.writeDraft(" + JSON.stringify(payload) + ")");
    record(tag + ": the forged write is accepted at the store level", !!write && write.ok === true, JSON.stringify(write));

    const dirs = readDraftDirs(userDataDir);
    const header = dirs[tabId] && dirs[tabId].current && dirs[tabId].current.header;
    record(tag + ": main writes filePath:null for the unregistered fileId (invariant #34)",
      !!header && header.origin && header.origin.kind === "file" && header.origin.filePath === null, JSON.stringify(header && header.origin));

    await crashApp(app);
    app = null;

    app = await launchApp(target, { label: "draft-forged-fileid-b", userDataDir });
    await waitForRows(app.cdp, 20000);
    const cdp2 = app.cdp;

    const gotMarker = await waitForMarker(cdp2, marker, 20000);
    record(tag + ": the forged draft opens as an unsaved copy rather than getting lost", !!gotMarker);
    const dirtyAfter = await isDirty(cdp2);
    record(tag + ": the copy is dirty", !!dirtyAfter);
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

async function caseRendererCrashRestores(target) {
  const tag = target.name + " draft: renderer crash of a CLEAN tab reloads unheld, closes with no prompt";
  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "renderer-crash-clean" });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    const cdp = app.cdp;

    await crashRenderer(cdp);
    await sleep(1000);

    const reconnected = await findPageTarget(app.port, 30000, { tabId });
    cdp2 = new CDPConn(reconnected.webSocketDebuggerUrl);
    await cdp2.open();
    await waitForRows(cdp2, 20000);

    const status = await draftStatusFor(cdp2);
    record(tag + ": a clean tab's crash never leaves a hold (nothing to protect)", !!status && status.held === false, JSON.stringify(status));

    await fireEval(cdp2, "window.splitpageDesktop.__testRequestClose()", { awaitPromise: false });
    const exited = await waitForExit(app.proc, 30000);
    record(tag + ": closing the reloaded, still-clean tab raises no unsaved dialog (exits clean)",
      exited === true && app.proc.exitCode === 0, "exited=" + exited + " exitCode=" + app.proc.exitCode);
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function findNoticeTarget(port, timeoutMs) {
  return pollNode(async () => {
    const { body } = await fetchJson(`http://127.0.0.1:${port}/json`);
    return (Array.isArray(body) ? body : []).find((t) => t.type === "page" && String(t.url).startsWith("data:text/html"));
  }, timeoutMs);
}

async function caseThirdCrashOffersReload(target, fixturesDir) {
  const tag = target.name + " draft: a third renderer crash shows a Reload page that brings the edit back";
  const filePath = writeFixture(fixturesDir, "case-third-crash-" + Date.now() + ".splitpage", "Third Crash Doc", [["a", "b"]]);
  const marker = "MARKER-THIRDCRASH-" + Date.now();
  let app = null;
  let cdp = null;
  try {
    app = await launchApp(target, { label: "third-crash", fixtures: [filePath] });
    await waitForRows(app.cdp, 20000);
    const tabId = await tabIdOfTarget(app.cdp);
    cdp = app.cdp;
    await addMarkerRow(cdp, marker);
    const write = await flushDraft(cdp);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));

    const crashThrice = async () => {
      for (let crash = 1; crash <= 3; crash++) {
        await crashRenderer(cdp);
        await sleep(1000);
        cdp.close();
        if (crash === 3) break;
        cdp = app.cdp = await connectTab(app, tabId);
        await waitForRows(cdp, 20000);
      }
      const notice = await findNoticeTarget(app.port, 20000);
      const page = new CDPConn(notice.webSocketDebuggerUrl);
      await page.open();
      return page;
    };

    const page = await crashThrice();
    const said = await poll(page, "document.body && document.body.innerText");
    record(tag + ": the page says the tab crashed and offers Reload", /crashed and was not reloaded/.test(said) && /Reload/.test(said), said);
    await fireEval(page, "document.querySelector('a').click()", { awaitPromise: false });
    page.close();

    cdp = app.cdp = await connectTab(app, tabId);
    await waitForRows(cdp, 20000);
    record(tag + ": Reload brings the unsaved edit back", !!await waitForMarker(cdp, marker, 20000));
    const status = await draftStatusFor(cdp);
    record(tag + ": the draft is still there", !!status && status.hasDraft === true, JSON.stringify(status));

    await crashRenderer(cdp);
    await sleep(1000);
    cdp.close();
    cdp = app.cdp = await connectTab(app, tabId);
    await waitForRows(cdp, 20000);
    record(tag + ": after Reload the next crash reloads by itself again", !!await waitForMarker(cdp, marker, 20000));
  } finally {
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
  }
}

async function caseCleanTabsWriteNothing(target) {
  const tag = target.name + " draft: an untouched tab writes nothing, even after idle";
  let app = null;
  try {
    app = await launchApp(target, { label: "clean-tabs-write-nothing" });
    await waitForRows(app.cdp, 20000);
    const cdp = app.cdp;

    await sleep(8000);

    const status = await draftStatusFor(cdp);
    record(tag + ": no draft write was ever made", !!status && status.writes === 0, JSON.stringify(status));

    const dirs = readDraftDirs(app.userDataDir);
    record(tag + ": no tab folder exists under drafts/", Object.keys(dirs).length === 0, JSON.stringify(Object.keys(dirs)));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseTornOffDirtyTabCrashRestoresOnce(target) {
  const tag = target.name + " draft: a torn-off dirty tab crashes and restores exactly once";
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-"));
  const marker = "MARKER-TORNOFF-" + Date.now();
  let app = null;
  let cdp2 = null;
  try {
    app = await launchApp(target, { label: "torn-off-dirty-crash", userDataDir });
    await waitForRows(app.cdp, 20000);

    const tab2Id = await shell(app.cdp, "createTab", {});
    cdp2 = await connectTab(app, tab2Id);
    await waitForRows(cdp2, 20000);

    await addMarkerRow(cdp2, marker);
    const write = await flushDraft(cdp2);
    record(tag + ": the flushed write lands", !!write && write.ok === true, JSON.stringify(write));

    const window2Id = await shell(app.cdp, "moveTabToWindow", { tabId: tab2Id, windowId: null });
    record(tag + ": setup — the dirty tab is torn off into a new window", !!window2Id);

    await crashApp(app);
    app = null;

    app = await launchApp(target, { label: "torn-off-dirty-crash-relaunch", userDataDir });
    await waitForRows(app.cdp, 20000);

    const listing = await pollNode(async () => {
      const l = await shell(app.cdp, "listTargets", {});
      const allTabs = l.windows.flatMap((w) => w.tabs);
      return allTabs.some((t) => t.dirty) ? l : null;
    }, 20000).catch(() => null);
    record(tag + ": relaunch recovers the torn-off tab's unsaved work", !!listing, JSON.stringify(listing));

    if (listing) {
      const allTabs = listing.windows.flatMap((w) => w.tabs);
      const dirtyTabs = allTabs.filter((t) => t.dirty);
      record(tag + ": exactly one tab is recovered, and it is the original tab id",
        dirtyTabs.length === 1 && dirtyTabs[0].tabId === tab2Id, JSON.stringify(dirtyTabs));
    }
  } finally {
    if (cdp2) { try { cdp2.close(); } catch {} }
    if (app) { await teardown(app, tag, { expectForceKill: ENDS_DIRTY }); rmrf(app.userDataDir); }
    rmrf(userDataDir);
  }
}

const PROMPTER_URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/\?teleprompter=1#script=([0-9a-f]{64})$/;

function statusWithHost(port, pathname, hostHeader) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method: "GET",
      headers: { host: hostHeader, connection: "close" } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on("error", () => resolve(null));
    req.setTimeout(8000, () => { req.destroy(); resolve(null); });
    req.end();
  });
}

async function externalOpens(cdp) {
  return (await shell(cdp, "externalOpens", {})) || [];
}

async function waitForExternalOpens(cdp, count, timeoutMs) {
  return pollNode(async () => {
    const list = await externalOpens(cdp);
    return list.length >= count ? list : null;
  }, timeoutMs || 15000).catch(() => null);
}

async function caseTeleprompterOpenInBrowserFile(target, fixturesDir) {
  const tag = target.name + " teleprompter: open in browser (file)";
  const marker = "PROMPTER-MARKER-" + Date.now();
  const fixturePath = writeFixture(fixturesDir, "prompter-open.splitpage", "Prompter — 🎬 Browser",
    [["Wide shot", "The first line the reader says out loud."], ["Close up", "A second line — with an em dash."]]);
  let app = null;
  try {
    app = await launchApp(target, { label: "prompter-open", fixtures: [fixturePath] });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Prompter — 🎬 Browser"), 20000);
    const dialogsBefore = await dialogsSeen(cdp);

    const bridgeArity = await evalPage(cdp, "typeof window.splitpageDesktop.openPrompterInBrowser === 'function' && window.splitpageDesktop.openPrompterInBrowser.length");
    record(tag + ": the bridge has openPrompterInBrowser() and it takes no argument", bridgeArity === 0, "length=" + bridgeArity);

    await evalPage(cdp, "window.__desktopTest.runMenuCommand('prompter-open-in-browser')", { awaitPromise: false });
    const opens1 = await waitForExternalOpens(cdp, 1);
    record(tag + ": View ▸ Present in Browser asks the OS to open exactly one URL", !!opens1 && opens1.length === 1, JSON.stringify(opens1));
    const m1 = opens1 && PROMPTER_URL_RE.exec(opens1[0]);
    record(tag + ": the URL is main's own loopback listener, ?teleprompter=1, token in the fragment", !!m1, opens1 ? opens1[0] : "");
    const toastOk = await toastContaining(cdp, "Opened in your browser", 10000);
    record(tag + ": the page says it opened, and that this window stays open", !!toastOk && toastOk.indexOf("stays open") !== -1, String(toastOk));

    let port1 = null, token1 = null;
    if (m1) {
      port1 = Number(m1[1]); token1 = m1[2];
      const base = `http://127.0.0.1:${port1}`;
      const page = await fetch(base + "/?teleprompter=1").then(async (r) => ({ status: r.status, text: await r.text() })).catch(() => null);
      record(tag + ": the listener serves the app page the desktop runs", !!page && page.status === 200 && page.text.indexOf('id="prompter"') !== -1,
        page ? "status=" + page.status : "no answer");
      const sw = await fetch(base + "/sw.js").then((r) => r.status).catch(() => null);
      record(tag + ": no service worker is offered on that origin", sw === 404, "status=" + sw);
      const script = await fetchJson(base + "/prompter-script/" + token1).catch(() => null);
      const onDisk = fs.readFileSync(fixturePath, "utf8");
      record(tag + ": the shared script is the saved file, byte for byte, under its own name",
        !!script && script.status === 200 && script.body && script.body.text === onDisk && script.body.name === "prompter-open.splitpage",
        script ? "status=" + script.status + " name=" + (script.body && script.body.name) : "no answer");
      record(tag + ": the shared script is served no-store", !!script && script.headers.get("cache-control") === "no-store",
        script ? String(script.headers.get("cache-control")) : "");
      const forged = await statusWithHost(port1, "/prompter-script/" + token1, "rebind.example:" + port1);
      record(tag + ": a request naming another Host is refused", forged === 403, "status=" + forged);
    }

    await addMarkerRow(cdp, marker);
    const dirtyNow = await poll(cdp, "(function(){ var b = document.getElementById('btn-save'); return !!(b && b.dataset.dirty === 'true' && b.dataset.state !== 'busy'); })()", 10000).catch(() => false);
    record(tag + ": setup — the tab is dirty", !!dirtyNow);
    await evalPage(cdp, "document.getElementById('btn-present').click(); true", { awaitPromise: false });
    await poll(cdp, "!document.getElementById('prompter').hidden", 10000);
    const btn = await evalPage(cdp, "(function(){ var b = document.getElementById('pp-voice'); return { text: b.textContent, disabled: b.disabled }; })()");
    record(tag + ": on desktop the voice button reads 'Open in browser to use Follow My Voice' and is enabled",
      !!btn && btn.text === "Open in browser to use Follow My Voice" && btn.disabled === false, JSON.stringify(btn));
    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    const opens2 = await waitForExternalOpens(cdp, 2);
    record(tag + ": the button saves first, then opens the browser", !!opens2 && opens2.length === 2, JSON.stringify(opens2));
    const onDisk2 = fs.readFileSync(fixturePath, "utf8");
    record(tag + ": the save landed on disk before the browser was asked", onDisk2.indexOf(marker) !== -1);
    record(tag + ": no native dialog was raised by any of it", (await dialogsSeen(cdp)) === dialogsBefore);
    const m2 = opens2 && opens2[1] && PROMPTER_URL_RE.exec(opens2[1]);
    if (m2) {
      const base2 = `http://127.0.0.1:${m2[1]}`;
      const script2 = await fetchJson(base2 + "/prompter-script/" + m2[2]).catch(() => null);
      record(tag + ": the browser gets the text just saved", !!script2 && script2.status === 200 && script2.body.text === onDisk2 && script2.body.text.indexOf(marker) !== -1,
        script2 ? "status=" + script2.status : "no answer");
      record(tag + ": same stable origin both times", Number(m2[1]) === port1, "ports " + port1 + " / " + m2[1]);
      const stale = await fetch(base2 + "/prompter-script/" + token1).then((r) => r.status).catch(() => null);
      record(tag + ": the tab's previous share is gone — one copy per tab, not one per click", stale === 404, "status=" + stale);
    } else {
      record(tag + ": the second URL has the listener's shape", false, opens2 ? String(opens2[1]) : "none");
    }
    const voiceStatus = await poll(cdp, "(function(){ var t = document.getElementById('pp-voice-status').textContent; return t.indexOf('Opened in your browser') !== -1 ? t : null; })()", 10000).catch(() => null);
    record(tag + ": the prompter's status line says so too", !!voiceStatus, String(voiceStatus));

    const tab1Id = await tabIdOfTarget(cdp);
    const status1 = await shell(cdp, "prompterShareStatus", {});
    record(tag + ": main holds exactly one share, for this tab", !!status1 && status1.listening === true &&
      status1.shares.length === 1 && status1.shares[0] === tab1Id, JSON.stringify(status1));
    const witnessId = await shell(cdp, "createTab", {});
    const witness = await connectTab(app, witnessId);
    await waitForRows(witness, 20000);
    await fireShell(cdp, "closeTab", { tabId: tab1Id });
    const closed = port1 ? await pollNode(() => portClosed(port1, "127.0.0.1"), 15000).catch(() => false) : false;
    record(tag + ": closing the tab drops its share and the listener closes", closed === true, "port=" + port1);
    const status2 = await shell(witness, "prompterShareStatus", {});
    record(tag + ": main holds no share afterwards", !!status2 && status2.listening === false && status2.shares.length === 0, JSON.stringify(status2));

    await leaveNewTabPage(witness);
    const pristineBefore = await dialogsSeen(witness);
    const inPage = await evalPage(witness, "(function(){ var more = document.getElementById('btn-present-more'); if (!more || more.hidden) return false; more.click(); var b = document.getElementById('present-menu-browser'); var shown = !document.getElementById('present-menu').hidden && b.textContent.indexOf('Present in browser…') === 0; if (shown) b.click(); return shown; })()");
    record(tag + ": Present ▸ Present in browser… is offered in the desktop app", inPage === true, String(inPage));
    const saveFirst = await toastContaining(witness, "Save this script first", 10000);
    record(tag + ": an unsaved new document is told to save first", !!saveFirst, String(saveFirst));
    await sleep(500);
    record(tag + ": ... and no Save dialog appears for it", (await dialogsSeen(witness)) === pristineBefore);
    const opens3 = await externalOpens(witness);
    record(tag + ": ... and nothing is opened in the browser", opens3.length === 2, JSON.stringify(opens3.length));
    try { cdp.close(); } catch { }
    app.cdp = witness;
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function caseTeleprompterVoiceDesktop(target, fixturesDir) {
  const tag = target.name + " teleprompter: Follow My Voice on desktop";
  const fixturePath = writeFixture(fixturesDir, "prompter-voice.splitpage", "Prompter — voice",
    [["Wide shot", "The first line the reader says out loud."], ["Close up", "A second line comes after it."]]);
  const micOne = "{0.0.1.00000000}.{11111111-1111-4111-8111-111111111111}";
  const micTwo = "{0.0.1.00000000}.{22222222-2222-4222-8222-222222222222}";
  const argsLog = path.join(fixturesDir, "prompter-voice-args.log");
  rmrf(argsLog);
  let app = null;
  try {
    app = await launchApp(target, {
      label: "prompter-voice",
      fixtures: [fixturePath],
      env: {
        SPLITPAGE_TEST_VOICE_HELPER: path.join(__dirname, "fake-voice-helper.mjs"),
        FAKE_VOICE_TEXT: "the first line the reader says",
        FAKE_VOICE_DEVICE: "Microphone (Smoke Test)",
        FAKE_VOICE_MICROPHONES: JSON.stringify([{ id: micOne, name: "Microphone (Smoke One)" }, { id: micTwo, name: "Microphone (Smoke Two)" }]),
        FAKE_VOICE_ARGS_LOG: argsLog
      }
    });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Prompter — voice"), 20000);
    const dialogsBefore = await dialogsSeen(cdp);

    const arity = await evalPage(cdp, "(function(){ var d = window.splitpageDesktop; return [d.voiceStatus.length, d.voiceStart.length, d.voiceStop.length, d.voiceMicrophones.length].join(','); })()");
    record(tag + ": voiceStatus/voiceStart/voiceStop/voiceMicrophones declare no argument to the page", arity === "0,0,0,0", String(arity));

    await evalPage(cdp, "document.getElementById('btn-present').click(); true", { awaitPromise: false });
    await poll(cdp, "!document.getElementById('prompter').hidden", 10000);
    const btn = await poll(cdp, "(function(){ var b = document.getElementById('pp-voice'); return b && !b.disabled ? { text: b.textContent } : null; })()", 10000).catch(() => null);
    record(tag + ": the voice button offers to listen here, not to open the browser",
      !!btn && btn.text === "Follow My Voice", JSON.stringify(btn));

    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    const listening = await poll(cdp, "(function(){ var b = document.getElementById('pp-voice'); return b.classList.contains('is-active') && b.textContent === 'Stop Following'; })()", 15000).catch(() => false);
    record(tag + ": clicking it starts following", listening === true);
    const tab1Id = await tabIdOfTarget(cdp);
    const st1 = await shell(cdp, "voiceStatus", {});
    record(tag + ": main runs one listener, for this tab", !!st1 && st1.running === true && st1.tabId === tab1Id && st1.started === 1, JSON.stringify(st1));
    const spoken = await poll(cdp, "document.querySelectorAll('#prompter .w.spoken').length >= 5", 15000).catch(() => false);
    record(tag + ": what the listener heard moves the prompter along the script", spoken === true);
    const micStatus = await evalPage(cdp, "document.getElementById('pp-voice-status').textContent");
    record(tag + ": the status names the microphone the listener said it uses (#118)",
      micStatus === "Listening — Microphone (Smoke Test)", String(micStatus));
    const opens = await externalOpens(cdp);
    record(tag + ": nothing is opened in the browser", opens.length === 0, JSON.stringify(opens));

    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    const stopped = await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    record(tag + ": Stop Following stops main's listener", !!stopped, JSON.stringify(stopped));
    const idle = await evalPage(cdp, "document.getElementById('pp-voice').textContent");
    record(tag + ": ... and the button is back to Follow My Voice", idle === "Follow My Voice", String(idle));

    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    await poll(cdp, "document.getElementById('pp-voice').classList.contains('is-active')", 15000).catch(() => false);
    const tab2Id = await shell(cdp, "createTab", {});
    const tab2 = await connectTab(app, tab2Id);
    await waitForRows(tab2, 20000);
    await leaveNewTabPage(tab2);
    await evalPage(tab2, "document.getElementById('btn-present').click(); true", { awaitPromise: false });
    await poll(tab2, "!document.getElementById('prompter').hidden", 10000);
    await poll(tab2, "!document.getElementById('pp-voice').disabled", 10000).catch(() => false);
    await evalPage(tab2, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    const taken = await poll(cdp, "(function(){ var t = document.getElementById('pp-voice-status').textContent; return t.indexOf('Another tab') !== -1 && !document.getElementById('pp-voice').classList.contains('is-active') ? t : null; })()", 15000).catch(() => null);
    record(tag + ": the first tab is told another tab is following now, and stops", !!taken, String(taken));
    const st2 = await shell(tab2, "voiceStatus", {});
    record(tag + ": main's one listener now belongs to the second tab", !!st2 && st2.running === true && st2.tabId === tab2Id, JSON.stringify(st2));

    await fireShell(cdp, "closeTab", { tabId: tab2Id });
    const gone = await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    record(tag + ": closing the listening tab stops its listener", !!gone, JSON.stringify(gone));
    try { tab2.close(); } catch { }

    const listed = await poll(cdp, "(function(){ var s = document.getElementById('pp-mic'); return s && !s.hidden && s.options.length === 3 ? Array.prototype.map.call(s.options, function (o) { return o.textContent; }).join('|') : null; })()", 15000).catch(() => null);
    record(tag + ": the teleprompter lists the microphones the desktop listener reports (#1162)",
      listed === "System default|Microphone (Smoke One)|Microphone (Smoke Two)", String(listed));
    await evalPage(cdp, "(function(){ var s = document.getElementById('pp-mic'); s.value = " + JSON.stringify(micTwo) + "; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    const chosen = await poll(cdp, "(function(){ var t = document.getElementById('pp-voice-status').textContent; return t === 'Listening — Microphone (Smoke Two)' ? t : null; })()", 15000).catch(() => null);
    record(tag + ": following on the chosen microphone names it (#1162)", !!chosen,
      String(await evalPage(cdp, "document.getElementById('pp-voice-status').textContent")));
    let argsSeen = [];
    try { argsSeen = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((line) => JSON.parse(line)); } catch { }
    record(tag + ": main lists with -List and starts the chosen microphone with -Device and its id, nothing else (#1162)",
      argsSeen.some((a) => a.length === 1 && a[0] === "-List") &&
      argsSeen.filter((a) => a.length > 0 && a[0] !== "-List").every((a) => a.length === 2 && a[0] === "-Device" && a[1] === micTwo) &&
      argsSeen.some((a) => a[0] === "-Device"), JSON.stringify(argsSeen));
    await evalPage(cdp, "document.getElementById('pp-voice').click(); true", { awaitPromise: false });
    await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    record(tag + ": no native dialog was raised by any of it", (await dialogsSeen(cdp)) === dialogsBefore);
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

function openRelayStream(port, pathname) {
  return new Promise((resolve) => {
    const events = [];
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method: "GET",
      headers: { host: `127.0.0.1:${port}`, accept: "text/event-stream" } }, (res) => {
      let buf = "";
      const ended = new Promise((r) => res.on("close", r));
      res.setEncoding("utf8");
      res.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (block.startsWith("data: ")) { try { events.push(JSON.parse(block.slice(6))); } catch { } }
        }
      });
      resolve({ status: res.statusCode, type: res.headers["content-type"], events, ended, close: () => req.destroy() });
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

function relayGet(port, pathname) {
  return new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, path: pathname, method: "GET",
      headers: { host: `127.0.0.1:${port}`, connection: "close" } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { body += d; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", () => resolve(null));
    req.end();
  });
}

async function caseTeleprompterVoiceRelay(target, fixturesDir) {
  const tag = target.name + " teleprompter: Follow My Voice relayed to the browser";
  const fixturePath = writeFixture(fixturesDir, "prompter-relay.splitpage", "Prompter — relay",
    [["Wide shot", "The first line the reader says out loud."]]);
  const micOne = "{0.0.1.00000000}.{11111111-1111-4111-8111-111111111111}";
  const micTwo = "{0.0.1.00000000}.{22222222-2222-4222-8222-222222222222}";
  const micGone = "{0.0.1.00000000}.{99999999-9999-4999-8999-999999999999}";
  const argsLog = path.join(fixturesDir, "prompter-relay-args.log");
  rmrf(argsLog);
  let app = null;
  try {
    app = await launchApp(target, {
      label: "prompter-relay",
      fixtures: [fixturePath],
      env: {
        SPLITPAGE_TEST_VOICE_HELPER: path.join(__dirname, "fake-voice-helper.mjs"),
        FAKE_VOICE_TEXT: "the first line the reader says",
        FAKE_VOICE_MICROPHONES: JSON.stringify([{ id: micOne, name: "Microphone (Relay One)" }, { id: micTwo, name: "Microphone (Relay Two)" }]),
        FAKE_VOICE_ARGS_LOG: argsLog
      }
    });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Prompter — relay"), 20000);
    const tab1Id = await tabIdOfTarget(cdp);

    await evalPage(cdp, "window.__desktopTest.runMenuCommand('prompter-open-in-browser')", { awaitPromise: false });
    const opens = await waitForExternalOpens(cdp, 1);
    const m = opens && /^http:\/\/127\.0\.0\.1:(\d+)\/\?teleprompter=1#script=([0-9a-f]{64})&voice=(\d+)-([0-9a-f]{64})$/.exec(opens[0]);
    record(tag + ": the URL carries a voice relay beside the script, on the same listener", !!m && m[1] === m[3] && m[2] !== m[4],
      opens ? opens[0] : "none");
    const toast = await toastContaining(cdp, "listens through this app", 10000);
    record(tag + ": the page says Follow My Voice there listens through this app", !!toast, String(toast));
    if (!m) return;
    const port = Number(m[1]);
    const st0 = await shell(cdp, "voiceStatus", {});
    record(tag + ": nothing listens until the browser asks", !!st0 && st0.running === false, JSON.stringify(st0));

    const stream = await openRelayStream(port, "/prompter-voice/" + m[4]);
    record(tag + ": the relay answers as an event stream", !!stream && stream.status === 200 && /^text\/event-stream/.test(stream.type || ""),
      stream ? stream.status + " " + stream.type : "no answer");
    if (!stream) return;
    const heard = await pollNode(async () => stream.events.some((e) => e.type === "final") ? stream.events : null, 15000).catch(() => null);
    record(tag + ": what the listener hears arrives down the stream (start, interim, final)",
      !!heard && heard[0].type === "start" && heard.some((e) => e.type === "interim") &&
      heard.some((e) => e.type === "final" && e.text === "the first line the reader says"), JSON.stringify(heard));
    const st1 = await shell(cdp, "voiceStatus", {});
    record(tag + ": main runs one listener, for this tab's browser copy", !!st1 && st1.running === true && st1.tabId === "relay:" + tab1Id,
      JSON.stringify(st1));
    const share1 = await shell(cdp, "prompterShareStatus", {});
    record(tag + ": the share holds one relay stream", !!share1 && share1.voiceStreams === 1, JSON.stringify(share1));

    stream.close();
    const stopped = await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    record(tag + ": the browser closing the stream stops main's listener", !!stopped, JSON.stringify(stopped));

    const listedMics = await relayGet(port, "/prompter-voice/" + m[4] + "/microphones");
    record(tag + ": the browser copy lists the desktop listener's microphones through the relay (#1162)",
      !!listedMics && listedMics.status === 200 &&
      listedMics.body === JSON.stringify({ microphones: [{ id: micOne, name: "Microphone (Relay One)" }, { id: micTwo, name: "Microphone (Relay Two)" }] }),
      JSON.stringify(listedMics));
    const forged = await relayGet(port, "/prompter-voice/" + m[4] + "?microphone=-List");
    const stForged = await shell(cdp, "voiceStatus", {});
    record(tag + ": a microphone id the desktop did not issue is refused and starts nothing (#1162)",
      !!forged && forged.status === 400 && !!stForged && stForged.running === false, JSON.stringify([forged, stForged]));
    const onTwo = await openRelayStream(port, "/prompter-voice/" + m[4] + "?microphone=" + encodeURIComponent(micTwo));
    const namedTwo = onTwo ? await pollNode(async () => onTwo.events.some((e) => e.type === "start") ? onTwo.events : null, 15000).catch(() => null) : null;
    record(tag + ": a chosen microphone is opened by main's listener and named down the stream (#1162)",
      !!namedTwo && namedTwo[0].type === "device" && namedTwo[0].name === "Microphone (Relay Two)", JSON.stringify(namedTwo));
    if (onTwo) onTwo.close();
    await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    const onGone = await openRelayStream(port, "/prompter-voice/" + m[4] + "?microphone=" + encodeURIComponent(micGone));
    const fellBack = onGone ? await pollNode(async () => onGone.events.some((e) => e.type === "start") ? onGone.events : null, 15000).catch(() => null) : null;
    record(tag + ": a chosen microphone that is not connected starts the default and says so first (#1162)",
      !!fellBack && fellBack[0].type === "fallback", JSON.stringify(fellBack));
    if (onGone) onGone.close();
    await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    let relayArgs = [];
    try { relayArgs = fs.readFileSync(argsLog, "utf8").trim().split("\n").map((line) => JSON.parse(line)); } catch { }
    record(tag + ": main lists with -List, passes only the listed id with -Device, and nothing for the rest (#1162)",
      relayArgs.some((a) => a.length === 1 && a[0] === "-List") &&
      relayArgs.filter((a) => a[0] === "-Device").length === 1 &&
      relayArgs.filter((a) => a[0] === "-Device").every((a) => a.length === 2 && a[1] === micTwo) &&
      relayArgs.every((a) => a.length === 0 || (a.length === 1 && a[0] === "-List") || a[0] === "-Device"), JSON.stringify(relayArgs));

    const again = await openRelayStream(port, "/prompter-voice/" + m[4]);
    await pollNode(async () => { const st = await shell(cdp, "voiceStatus", {}); return st && st.running ? st : null; }, 10000).catch(() => null);
    const witnessId = await shell(cdp, "createTab", {});
    const witness = await connectTab(app, witnessId);
    await waitForRows(witness, 20000);
    await fireShell(cdp, "closeTab", { tabId: tab1Id });
    const ended = again ? await Promise.race([again.ended.then(() => true), sleep(10000).then(() => false)]) : false;
    record(tag + ": closing the desktop tab ends its browser copy's relay", ended === true);
    const gone = await pollNode(async () => { const st = await shell(witness, "voiceStatus", {}); return st && st.running === false ? st : null; }, 10000).catch(() => null);
    record(tag + ": ... and stops the listener", !!gone, JSON.stringify(gone));
    try { cdp.close(); } catch { }
    app.cdp = witness;
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }
}

async function chromiumLaunches(cdp) {
  return (await shell(cdp, "chromiumLaunches", {})) || [];
}

async function caseTeleprompterPresentInChromium(target, fixturesDir) {
  const tag = target.name + " teleprompter: present in chromium";
  const fixturePath = writeFixture(fixturesDir, "prompter-chromium.splitpage", "Prompter — chromium",
    [["Wide shot", "The first line the reader says out loud."]]);
  let app = null;
  try {
    app = await launchApp(target, {
      label: "prompter-chromium",
      fixtures: [fixturePath],
      env: {
        SPLITPAGE_TEST_CHROMIUM: "edge",
        SPLITPAGE_TEST_VOICE_HELPER: path.join(__dirname, "fake-voice-helper.mjs")
      }
    });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Prompter — chromium"), 20000);
    const arity = await evalPage(cdp, "typeof window.splitpageDesktop.openPrompterInChromium === 'function' && window.splitpageDesktop.openPrompterInChromium.length");
    record(tag + ": the bridge has openPrompterInChromium() and it takes no argument", arity === 0, "length=" + arity);

    const offered = await evalPage(cdp, "!document.getElementById('menu-present-chromium') && !document.querySelector('[data-cmd=\"prompter-open-in-chromium\"]')");
    record(tag + ": the page offers no separate Chromium entry", offered === true, String(offered));
    const answer = await evalPage(cdp, "window.splitpageDesktop.openPrompterInChromium()");
    record(tag + ": the bridge answers ok and names the browser", !!answer && answer.ok === true && answer.browser === "Microsoft Edge", JSON.stringify(answer));
    const launched = await pollNode(async () => { const l = await chromiumLaunches(cdp); return l.length ? l : null; }, 15000).catch(() => null);
    record(tag + ": main starts the Chromium browser it found, once", !!launched && launched.length === 1 && launched[0].browser === "edge", JSON.stringify(launched));
    const m = launched && PROMPTER_URL_RE.exec(launched[0].url);
    record(tag + ": on the same loopback prompter URL, with no voice relay", !!m, launched ? launched[0].url : "");
    if (m) {
      const script = await fetchJson(`http://127.0.0.1:${m[1]}/prompter-script/${m[2]}`).catch(() => null);
      record(tag + ": the script is served for it", !!script && script.status === 200 && script.body.text === fs.readFileSync(fixturePath, "utf8"),
        script ? "status=" + script.status : "no answer");
    }
    const opens = await externalOpens(cdp);
    record(tag + ": the default browser is not asked", opens.length === 0, JSON.stringify(opens));
  } finally {
    if (app) { await teardown(app, tag); rmrf(app.userDataDir); }
  }

  app = null;
  try {
    app = await launchApp(target, { label: "prompter-chromium-none", fixtures: [fixturePath], env: { SPLITPAGE_TEST_CHROMIUM: "none" } });
    const cdp = app.cdp;
    await waitForRows(cdp, 20000);
    await poll(cdp, "(window.__splitpageFormats.state()||{}).title === " + JSON.stringify("Prompter — chromium"), 20000);
    const none = await evalPage(cdp, "window.splitpageDesktop.openPrompterInChromium()");
    record(tag + ": with none installed the bridge refuses with NO_CHROMIUM", !!none && none.ok === false && none.code === "NO_CHROMIUM", JSON.stringify(none));
    record(tag + ": ... nothing is started", (await chromiumLaunches(cdp)).length === 0);
    record(tag + ": ... nor handed to the default browser", (await externalOpens(cdp)).length === 0);
    const status = await shell(cdp, "prompterShareStatus", {});
    record(tag + ": ... and nothing is shared", !!status && status.listening === false && status.shares.length === 0, JSON.stringify(status));
  } finally {
    if (app) { await teardown(app, tag + " (none)"); rmrf(app.userDataDir); }
  }
}

async function caseWindowCloseCanary() {
  const tag = "src window.close() canary";
  const srcDir = path.join(DESKTOP_DIR, "..", "src");
  let files;
  try {
    files = fs.readdirSync(srcDir, { recursive: true }).map(String).filter((f) => /\.(js|ts)$/.test(f) && !f.split(path.sep).includes("test"));
  } catch (e) {
    record(tag + ": src is readable", false, "exception: " + (e && e.message ? e.message : String(e)));
    return;
  }
  const offenders = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(srcDir, f), "utf8");
    if (text.indexOf("window.close(") !== -1) offenders.push(f);
  }
  record(tag + ": the app code was scanned", files.length > 0, String(files.length));
  record(tag + ": no window.close( call anywhere in the app code under src", offenders.length === 0, offenders.join(", "));
}

function casePackageVariant(target) {
  const indexPath = path.join(path.dirname(target.exe), "resources", "splitpage", "index.html");
  let leaked;
  try {
    leaked = leakedHooks(fs.readFileSync(indexPath, "utf8"));
  } catch (e) {
    record(target.name + ": the packaged index.html is readable", false, e && e.message ? e.message : String(e));
    return;
  }
  if (target.variant === "release") {
    record(target.name + ": the package is a release build (no hook outside the release list)", leaked.length === 0, leaked.join(", "));
  } else {
    record(target.name + ": the package is a test build (it has the hooks a release build leaves out)", leaked.length > 0, leaked.length ? leaked.join(", ") : "none found");
  }
}

async function runTargetSuite(target, groupFilter, shard) {
  console.log(`\n==== target: ${target.name} (${target.exe})${target.hookFree ? " — hook-free groups only" : ""} ====`);
  if (target.variant) casePackageVariant(target);
  // why: main records paths through the native realpath, which expands 8.3 short names such as RUNNER~1.
  const fixturesDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "splitpage-smoke-fixtures-")));
  const hookFree = { hookFree: true };
  const groups = [
    ["open/boot/security", () => caseBootAndSecurity(target), hookFree],
    ["incomplete link warning", () => caseIncompleteLink(target, fixturesDir), hookFree],
    ["open/save/conflict/save-as/export", () => caseOpenSaveConflictExport(target, fixturesDir)],
    ["file dialogs: saved script folder survives restart", () => caseOpenDialogFolder(target, fixturesDir)],
    ["first-save title and version", () => caseFirstSaveTitle(target, fixturesDir)],
    ["desktop PDF export: script, packing lists, shot list", () => caseDesktopPdfExport(target, fixturesDir)],
    ["desktop PDF export: a picture that cannot load prints a placeholder", () => caseDesktopPdfUnavailablePicture(target, fixturesDir)],
    ["desktop PDF export: damaged pictures print placeholders, irregular ones print", () => caseDesktopPdfDamagedPictures(target, fixturesDir)],
    ["window reveal", () => caseWindowReveal(target, fixturesDir)],
    ["second instance", () => caseSecondInstance(target, fixturesDir)],
    ["second instance (relative path)", () => caseSecondInstanceRelativePath(target, fixturesDir)],
    ["desktop handoff: manual join", () => caseDesktopHandoffJoin(target)],
    ["desktop handoff: unknown startup queue", () => caseQueuedUnknownHandoffs(target)],
    ["desktop handoff: startup queue", () => caseQueuedDesktopHandoffs(target), { windowsOnly: "Windows key store smoke" }],
    ["session restore", () => caseSessionRestore(target, fixturesDir)],
    ["update status", () => caseUpdateStatus(target), hookFree],
    ["update download", () => caseUpdateDownload(target), hookFree],
    ["update invalid feed", () => caseUpdateInvalidFeed(target), hookFree],
    ["update without a checksum", () => caseUpdateNoChecksum(target), hookFree],
    ["update redirected off the release host", () => caseUpdateRedirectOffOrigin(target), hookFree],
    ["unsaved-changes close", () => caseUnsavedChangesClose(target), hookFree],
    ["close authority (no user gesture)", () => caseCloseAuthorityNoGesture(target)],
    ["page-initiated window.close() (documented)", () => caseCloseFromPageIsUnguarded(target)],
    ["quit authority (no user gesture)", () => caseQuitAuthorityNoGesture(target)],
    ["clean close (regression)", () => caseCleanClose(target), hookFree],
    ["tabstrip origin", () => caseTabstripOrigin(target), hookFree],
    ["Ctrl+T new tab (__testShell createTab)", () => caseCtrlTNewTab(target)],
    ["Edit menu: Undo and Redo", () => caseEditMenuUndoRedo(target, fixturesDir)],
    ["desktop tabs: keys, tab menu, inactive strip, font", () => caseTabKeysMenuAndStrip(target, fixturesDir)],
    ["desktop menu on empty space", () => caseEmptySpaceMenu(target, fixturesDir)],
    ["routing: pristine reuse / dirty->new tab / path dedupe", () => caseTabRoutingRules(target, fixturesDir)],
    ["close-tab: clean vs dirty, only that tab", () => caseCloseTabCleanAndDirty(target)],
    ["close-tab: last tab closes window, last window quits", () => caseLastTabClosesWindowLastWindowQuits(target)],
    ["window close: 2 dirty tabs + another window (one dialog)", () => caseWindowCloseTwoDirtyTabs(target)],
    ["quit: dirty tabs in two windows (one answer per attempt)", () => caseQuitTwoWindowsDirty(target)],
    ["tear-off preserves live tab state", () => caseTearOffPreservesState(target)],
    ["restore at launch: two windows, missing file skipped", () => caseRestoreAtLaunch(target, fixturesDir), hookFree],
    ["restore at launch: unopened tabs survive a crash, a close, a move and a quit", () => caseRestoreDeferredTabs(target, fixturesDir)],
    ["inactive local tab suspension", () => caseInactiveTabSuspension(target, fixturesDir)],
    ["v1->v2 migration; corrupt JSON boots fresh", () => caseV1MigrationAndCorruptJson(target, fixturesDir)],
    ["restore at launch: a stored server tab is dropped, the other tabs are kept", () => caseRestoreStoredServerTabs(target, fixturesDir)],
    ["recents: recorded/listed/removed/cleared, capped and path-free",() => caseRecentDocuments(target, fixturesDir), hookFree],
    ["save-in-place birthtime vs the duplicate rule", () => caseAtomicSaveKeepsBirthtime(target, fixturesDir)],
    ["duplicate document id across tabs (DOC-CLAIMS)", () => caseDuplicateDocIdAcrossTabs(target, fixturesDir)],
    ["history: editor save, panel restore, quit and relaunch", () => caseHistoryEditorRestoreRelaunch(target, fixturesDir)],
    ["history: round trip (put/list/get/copy/touch/Older put/usage) + relaunch", () => caseHistoryRoundTripAndRelaunch(target), hookFree],
    ["history: id validation", () => caseHistoryIdValidation(target), hookFree],
    ["history: exit-after-body fault, relaunch shows the prior generation", () => caseHistoryKillAfterBody(target), hookFree],
    ["history: torn index.json falls back to index.prev.json", () => caseHistoryTornIndex(target), hookFree],
    ["history: damaged entries preserve intact versions", () => caseHistoryDamagedEntries(target), hookFree],
    ["history: export keeps intact versions and images beside damage", () => caseHistoryDamagedExport(target)],
    ["history: opaque entries survive writes and backup retention", () => caseHistoryOpaqueWrites(target), hookFree],
    ["history: cap-driven eviction + 50-per-document trim", () => caseHistoryCapEviction(target), hookFree],
    ["history: concurrent puts + a copy, one queue, two tabs", () => caseHistoryConcurrentPuts(target), hookFree],
    ["history: legacy localStorage migration into Older", () => caseHistoryLegacyMigration(target), hookFree],
    ["history: FORMAT ahead of ours goes read-only", () => caseHistoryNewerFormatReadOnly(target), hookFree],
    ["history: 3.0.0's v1-backup/ is deleted at launch, v2 history intact", () => caseHistoryV1BackupRemoved(target), hookFree],
    ["history: a raw v1 tree is left dormant, history starts fresh", () => caseHistoryV1RawTreeDormant(target), hookFree],
    ["blobs: put/get/missing over the bridge, bad sha refused, relaunch", () => caseBlobRoundTripAndRelaunch(target), hookFree],
    ["draft: crash-recovery of an untitled document", () => caseDraftCrashUntitled(target)],
    ["draft: crash-recovery brings a picture back from the blob folder (#82)", () => caseDraftCrashWithImage(target)],
    ["gallery: a dropped video file opens through main only (#135)", () => caseGalleryVideoFile(target)],
    ["gallery: a dropped video is copied beside the script and opens from there after a restart (#259)", () => caseGalleryVideoBundle(target)],
    ["gallery: an attached PDF is copied beside the script and opens after a restart; a program is refused (#256)", () => caseGalleryAttachFile(target)],
    ["gallery: Create bundle copies old document paths without granting Move (#260)", () => caseCreateBundle(target)],
    ["gallery: Export with the script's files writes one zip whose script links its files by bundled name (#260)", () => caseGalleryExportWithFiles(target)],
    ["gallery: a pasted video link's thumbnail comes through main, by host and id (#141)", () => caseGalleryVideoThumbnail(target)],
    ["draft: renderer crash of a dirty file tab (F1F2-01)", () => caseDraftCrashDirtyFile(target, fixturesDir)],
    ["draft: file changed on disk while down (merge)", () => caseDraftFileChangedOnDisk(target, fixturesDir)],
    ["draft: file deleted while down (unsaved copy)", () => caseDraftFileDeleted(target, fixturesDir)],
    ["draft: quit without saving discards every draft", () => caseQuitWithoutSavingDeletesDrafts(target, fixturesDir)],
    ["draft: closing one tab without saving discards only that draft", () => caseLeaveWithoutSavingDeletesOnlyThatDraft(target, fixturesDir)],
    ["draft: moved file, close tab asks and keeps a copy (#258)", () => caseMovedFileCloseTabKeepsCopy(target, fixturesDir)],
    ["draft: moved file, quit keeps the drafts (#258)", () => caseMovedFileQuitKeepsCopies(target, fixturesDir)],
    ["draft: moved file, window close asks and keeps a copy (#258)", () => caseMovedFileWindowCloseAsks(target, fixturesDir)],
    ["draft: moved file, tab close asks again when the copy can't be kept (#496)", () => caseMovedFileUnkeptCopyAsksOnTabClose(target, fixturesDir)],
    ["draft: moved file, quit asks again when the copy can't be kept (#496)", () => caseMovedFileUnkeptCopyAsksOnQuit(target, fixturesDir)],
    ["draft: moved file, window close asks again when the copy can't be kept (#496)", () => caseMovedFileUnkeptCopyAsksOnWindowClose(target, fixturesDir)],
    ["draft: session end keeps a copy of a clean tab whose file is gone (#492)", () => caseSessionEndKeepsGoneFileCopy(target, fixturesDir)],
    ["draft: moved file, a tab close and a window close at once never lose the script (#505)", () => caseMovedFileTabAndWindowCloseTogether(target, fixturesDir)],
    ["draft: moved file, a tab whose writer stopped without a copy is asked about again (#505)", () => caseMovedFileWriterStoppedAsksAgain(target, fixturesDir)],
    ["draft: session end flushes a dirty file tab before the file check (#505)", () => caseSessionEndFlushesDirtyTabFirst(target, fixturesDir)],
    ["close check: a tab close backing off for a cancelled quit stops holding its copy (#507)", () => caseCloseBackOffReleasesCopy(target, fixturesDir, "quit")],
    ["close check: a tab close backing off for a cancelled window close stops holding its copy (#507)", () => caseCloseBackOffReleasesCopy(target, fixturesDir, "window close")],
    ["close check: a tab close backing off for a session end keeps the session end's hold (#507)", () => caseCloseBackOffKeepsSessionEndHold(target, fixturesDir)],
    ["close check: a plain flush during a window close can't remove a kept copy (#498)", () => caseHeldCopySurvivesPlainFlush(target, fixturesDir)],
    ["close check: a failed tab close check asks again next time (#508)", () => caseCloseCheckFailureAsksAgain(target, fixturesDir, "tab close")],
    ["close check: a failed window close check asks again next time (#508)", () => caseCloseCheckFailureAsksAgain(target, fixturesDir, "window close")],
    ["close check: a failed quit check asks again next time (#508)", () => caseCloseCheckFailureAsksAgain(target, fixturesDir, "quit")],
    ["close check: a tab opened during a window close's check is asked about (#509)", () => caseTabOpenedDuringCloseCheck(target, fixturesDir, "window close")],
    ["close check: a tab opened during a quit's check is asked about (#509)", () => caseTabOpenedDuringCloseCheck(target, fixturesDir, "quit")],
    ["close check: tabs moved out during a window close's check stay as they were, and the saved layout follows them (#509, #531)", () => caseTabsMovedOutDuringWindowClose(target, fixturesDir)],
    ["close check: a tab edited during a window close's copy wait is asked about again (#532)", () => caseTabEditedDuringCloseCheck(target, fixturesDir, "window close")],
    ["close check: a tab edited during a quit's copy wait is asked about again (#532)", () => caseTabEditedDuringCloseCheck(target, fixturesDir, "quit")],
    ["native replica OS key store", () => caseNativeReplicaKeyStore(target), { hookFree, windowsOnly: "Windows key store smoke" }],
    ["relay owner setup", () => caseRelayOwnerSetup(target), { hookFree, windowsOnly: "Windows key store smoke" }],
    ["relay account enrolment", () => caseRelayAccountEnrolment(target), { hookFree, windowsOnly: "Windows key store smoke" }],
    ["sharing a script", () => caseShareScript(target, fixturesDir), { windowsOnly: "Windows key store smoke" }],
    ["sharing a script: tab restore", () => caseSharedTabRestore(target, fixturesDir), { windowsOnly: "Windows key store smoke" }],
    ["draft: power-cut mid-write keeps the first generation", () => caseDraftCrashMidWrite(target)],
    ["draft: both generations corrupt -> quarantined, seed boot", () => caseDraftCorrupt(target)],
    ["draft: ENOSPC pauses writes, one sticky toast, then resumes", () => caseDraftDiskFull(target)],
    ["draft: forged fileId opens as an untitled copy", () => caseDraftForgedFileId(target)],
    ["draft: renderer crash of a clean tab (J-1)", () => caseRendererCrashRestores(target)],
    ["draft: a third renderer crash offers Reload", () => caseThirdCrashOffersReload(target, fixturesDir)],
    ["draft: clean tabs write nothing, even after idle", () => caseCleanTabsWriteNothing(target), hookFree],
    ["draft: a torn-off dirty tab crashes and restores exactly once", () => caseTornOffDirtyTabCrashRestoresOnce(target)],
    ["teleprompter: open in browser (file, save-first, share lifetime)", () => caseTeleprompterOpenInBrowserFile(target, fixturesDir)],
    ["teleprompter: Follow My Voice on desktop (fake listener)", () => caseTeleprompterVoiceDesktop(target, fixturesDir)],
    ["teleprompter: voice relay to Present in Browser (fake listener)", () => caseTeleprompterVoiceRelay(target, fixturesDir)],
    ["teleprompter: present in chromium (Use Chromium Speech Recognition)", () => caseTeleprompterPresentInChromium(target, fixturesDir)],
    ["window.close() canary (src grep)", () => caseWindowCloseCanary(), hookFree]
  ];
  hookFreeRun = !!target.hookFree;
  try {
    groups.forEach(([name]) => groupNames.add(name));
    groupsRegistered += groups.length;
    for (const [position, [name, fn, opts]] of groups.entries()) {
      if (groupFilter && !name.toLowerCase().includes(groupFilter)) continue;
      if (!inShard(position, shard)) continue;
      groupsRun++;
      if (opts && opts.windowsOnly && !IS_WINDOWS) {
        groupsSkipped++;
        skip(target.name + ": " + name + " (group)", WINDOWS_ONLY + " — " + opts.windowsOnly);
        continue;
      }
      if (target.hookFree && !(opts && opts.hookFree)) {
        groupsSkipped++;
        skip(target.name + ": " + name + " (group)", HOOK_GROUP);
        continue;
      }
      groupsStarted++;
      currentGroup = target.name + ": " + name;
      const checksBefore = totalChecks;
      try {
        await fn();
      } catch (e) {
        record(target.name + ": " + name + " (group)", false, "uncaught exception: " + (e && e.message ? e.message : String(e)));
      }
      if (totalChecks === checksBefore) groupsWithoutChecks.push(currentGroup);
      currentGroup = null;
    }
  } finally {
    hookFreeRun = false;
    rmrf(fixturesDir);
  }
}

async function main() {
  const { exe, onlyTarget, onlyGroup, shard, hookFree } = parseCliArgs(process.argv.slice(2));
  const groupFilter = onlyGroup ? onlyGroup.toLowerCase() : null;
  // why: every finished run ends in process.exit, so an emptied event loop means a step awaited something that died.
  process.once("beforeExit", () => {
    console.log("");
    console.log("INCOMPLETE RUN - the smoke stopped " + (currentGroup ? "during " + JSON.stringify(currentGroup) : "between groups") +
      " with nothing left to wait for: " + groupsStarted + " of " + groupsRegistered + " groups started, " +
      passedChecks + "/" + totalChecks + " desktop checks passed");
    process.exit(1);
  });
  let targets = resolveTargets(exe);
  if (onlyTarget) targets = targets.filter((t) => t.name === onlyTarget);
  targets.forEach((t) => { t.hookFree = hookFree || t.variant === "release"; });
  if (!targets.some((t) => !t.cannotRun)) {
    targets.filter((t) => t.cannotRun).forEach((t) => console.error("SKIP - " + t.name + " :: " + t.cannotRun));
    console.error(
      "No target found. Nothing to test.\n" +
      "  dev:      " + devElectronExe() + " (run `npm install` in desktop/)\n" +
      (IS_WINDOWS
        ? "  packaged: desktop/dist/win-unpacked/Splitpage.exe, desktop/dist/win-arm64-unpacked/Splitpage.exe\n" +
          "  test package: desktop/dist-test/win-unpacked/Splitpage.exe, desktop/dist-test/win-arm64-unpacked/Splitpage.exe\n"
        : "  packaged: Windows only — not looked for on " + process.platform + "\n"));
    process.exit(1);
  }
  console.log("Targets: " + targets.map((t) => t.name).join(", "));
  console.log("Platform: " + process.platform + "/" + process.arch +
    (process.platform === "linux" ? " (needs a display — run under `xvfb-run -a`)" : ""));
  if (groupFilter) {
    console.log("");
    console.log("!!! GROUP FILTER --only-group " + JSON.stringify(onlyGroup) + " — a DEBUGGING run.");
    console.log("!!! Most groups will not run at all. Whatever this prints is not coverage.");
  }

  for (const target of targets) {
    if (target.cannotRun) {
      skip(target.name + " (whole target)", target.cannotRun);
      continue;
    }
    try {
      await runTargetSuite(target, groupFilter, shard);
    } catch (e) {
      record(target.name + ": target suite", false, "uncaught exception: " + (e && e.stack || e));
    }
  }

  if (groupFilter && groupsRun === 0) {
    console.log("");
    console.log("NO GROUP MATCHED --only-group " + JSON.stringify(onlyGroup) + ". It matches the registered group");
    console.log("name (e.g. \"open/boot/security\"), not the tag printed on each check line (\"boot+security\").");
    console.log("Registered groups:");
    groupNames.forEach((n) => console.log("  " + n));
    console.log("NOTHING RAN - 0 desktop checks — PARTIAL RUN matched nothing");
    process.exit(1);
  }

  console.log("");
  if (skippedLines.length) {
    console.log(`SKIPPED (${skippedLines.length}) — not run here, so not covered:`);
    skippedLines.forEach((l) => console.log("  - " + l));
    console.log("");
  } else {
    console.log("SKIPPED (0) — every check in this file ran.");
    console.log("");
  }
  if (unexpectedForceKills.length) {
    console.log(`FORCE-KILLED (${unexpectedForceKills.length}) — Browser.close did not close these, and they were not expected to need the kill:`);
    unexpectedForceKills.forEach((l) => console.log("  - " + l));
    console.log("");
  }
  if (groupsWithoutChecks.length) {
    console.log(`NO CHECKS (${groupsWithoutChecks.length}) — these groups ran and recorded nothing:`);
    groupsWithoutChecks.forEach((l) => console.log("  - " + l));
    console.log("");
  }
  console.log(`GROUPS - ${groupsStarted} of ${groupsRegistered} ran, ${groupsSkipped} skipped` +
    (groupFilter || shard ? `, ${groupsRegistered - groupsRun} left out by ${groupFilter ? "--only-group" : "--shard"}` : "") +
    `, ${groupsWithoutChecks.length} recorded no check`);
  const groupNote = ` in ${groupsStarted} of ${groupsRegistered} groups`;
  const skipNote = (skippedLines.length ? `, ${skippedLines.length} skipped` : "") +
    (groupFilter ? ` — PARTIAL RUN, --only-group ${JSON.stringify(onlyGroup)}` : "") +
    (shard ? ` — SHARD ${shard.index}/${shard.total}, every shard is required` : "");
  if (passedChecks === totalChecks) {
    console.log(`ALL PASS - ${passedChecks}/${totalChecks} desktop checks${groupNote}${skipNote}`);
    process.exit(0);
  } else {
    console.log(`FAILURES (${totalChecks - passedChecks}):`);
    failureLines.forEach((l) => console.log("  - " + l));
    console.log(`${passedChecks}/${totalChecks} desktop checks passed${groupNote}${skipNote}`);
    process.exit(1);
  }
}

export function setHookFreeRun(on) { hookFreeRun = !!on; }
export function checkCounts() { return { totalChecks, passedChecks, failureLines: [...failureLines] }; }
export { evalPage, fireEval };

if (isMain(import.meta.url)) {
  main().catch((e) => {
    console.error("smoke.mjs crashed:", e && e.stack || e);
    process.exit(1);
  });
}
