import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { freemem, tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { REPO } from "./source-scan.mjs";
import { PROBE, SCALE } from "./perf-record.mjs";

const args = Object.fromEntries(process.argv.slice(2).map(a => {
  const [name, ...rest] = a.replace(/^--/, "").split("=");
  return [name, rest.length ? rest.join("=") : "1"];
}));
const SETUP = args.setup ?? "A";
const CYCLES = Number(args.cycles ?? 300);
const MINUTES = Number(args.minutes ?? 65);
const EVERY = Number(args.every ?? 10);
const REOPEN_EVERY = Number(args.reopenEvery ?? 10);
const LIGHT = Boolean(args.light);
const FLOOR_MB = Number(args.floor ?? 300);
const OUT = resolve(args.out ?? join(tmpdir(), `soak-${SETUP}`));
const ALL_STEPS = ["type", "delete", "undoredo", "split", "tag", "comment", "broll", "picture", "tabs", "commandmenu", "find", "settings", "history", "panels", "save", "reopen"];
const STEPS = new Set(args.steps ? args.steps.split(",") : ALL_STEPS);
const KEY_GAP = Number(args.gap ?? (SETUP === "C" ? 25 : 8));
const SNAPSHOTS = new Set((args.snapshots ?? "").split(",").filter(Boolean).map(Number));
const EDGE = process.env.SPLITPAGE_CHROME ?? `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`;
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const note = text => { const line = `${new Date().toISOString()} ${text}`; appendFileSync(join(OUT, "run.log"), line + "\n"); console.log(line); };

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml" };
const ORIGIN_PAGE = "<!doctype html><title>soak</title>";

async function freePort() {
  const s = createNetServer();
  await new Promise(r => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise(r => s.close(r));
  return port;
}

async function staticServer() {
  const server = createHttpServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (path === "/") path = "/index.html";
    const file = resolve(REPO, "." + path);
    try {
      if (path === "/blank.html") { res.setHeader("Content-Type", MIME[".html"]); return res.end(ORIGIN_PAGE); }
      if (!file.startsWith(REPO + sep)) throw new Error("outside");
      const body = readFileSync(file);
      res.setHeader("Content-Type", MIME[extname(file)] ?? "application/octet-stream");
      res.end(body);
    } catch { res.statusCode = 404; res.end(); }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, bad) => { ws.addEventListener("open", ok, { once: true }); ws.addEventListener("error", bad, { once: true }); });
  let id = 0;
  const pending = new Map(), listeners = new Map();
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
      const wait = pending.get(message.id);
      if (!wait) return;
      pending.delete(message.id);
      clearTimeout(wait.timer);
      if (message.error) wait.bad(new Error(message.error.message));
      else wait.ok(message.result);
    } else listeners.get(message.method)?.(message.params);
  });
  ws.addEventListener("close", () => { for (const wait of pending.values()) { clearTimeout(wait.timer); wait.bad(new Error("socket closed")); } });
  return {
    on: (method, fn) => listeners.set(method, fn),
    send(method, params = {}, timeout = 60000) {
      const mine = ++id;
      return new Promise((ok, bad) => {
        const timer = setTimeout(() => { pending.delete(mine); bad(new Error(`${method} timed out`)); }, timeout);
        pending.set(mine, { ok, bad, timer });
        ws.send(JSON.stringify({ id: mine, method, params }));
      });
    },
    close: () => ws.close()
  };
}

const INIT = `
try { localStorage.getItem('splitpage-onboarding') || localStorage.setItem('splitpage-onboarding', JSON.stringify({ v: 1, done: true, skipped: true, at: 'harness' })); } catch (e) {}
if (!/[?&]newtab=1/.test(location.search)) { window.__splitpageNoNewTab = true; }
window.__splitpageNoRemote = true;
window.__soakErrors = [];
addEventListener('error', function (e) { if (window.__soakErrors.length < 20) window.__soakErrors.push(String(e.message)); });
addEventListener('unhandledrejection', function (e) { if (window.__soakErrors.length < 20) window.__soakErrors.push(String(e.reason && e.reason.stack || e.reason)); });
window.__disk = {};
window.__handle = function (name) {
  var d = window.__disk;
  d[name] = d[name] || { body: '', at: 1000 };
  return { kind: 'file', name: name, soakName: name, isSameEntry: async function (o) { return !!o && o.soakName === name; },
    queryPermission: async function () { return 'granted'; }, requestPermission: async function () { return 'granted'; },
    getFile: async function () { return new File([d[name].body], name, { lastModified: d[name].at }); },
    createWritable: async function () { var parts = []; return { write: async function (chunk) { parts.push(chunk && chunk.type === 'write' ? chunk.data : chunk); },
      close: async function () { d[name].body = await new Blob(parts).text(); d[name].at += 1000; }, abort: async function () {}, truncate: async function () {} }; } };
};
window.__pick = 'first.splitpage';
window.showSaveFilePicker = async function () { return window.__handle(window.__pick); };
window.showOpenFilePicker = async function () { return [window.__handle(window.__pick)]; };
`;

async function openBrowser(label) {
  const profile = mkdtempSync(join(tmpdir(), `soak-edge-${label}-`));
  const port = await freePort();
  const proc = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", "--disable-gpu", "--disable-features=Translate,msEdgeSplitScreen,msImplicitSignin",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--window-size=1440,960", "about:blank"], { stdio: "ignore" });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(200);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page"); } catch {}
  }
  if (!target) throw new Error("no page target");
  const page = await cdp(target.webSocketDebuggerUrl);
  await page.send("Page.enable");
  await page.send("Performance.enable");
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: INIT });
  let chooser = null;
  page.on("Page.fileChooserOpened", params => { chooser?.(params); });

  const b = {
    page, profile, proc,
    async js(expression, timeout) {
      const r = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }, timeout);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async until(expression, ms = 15000) {
      const end = Date.now() + ms;
      for (;;) {
        if (await b.js(`!!(${expression})`)) return;
        if (Date.now() > end) throw new Error(`waited ${ms} ms for ${expression}`);
        await sleep(50);
      }
    },
    frames: () => b.js("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))"),
    async point(selector) {
      const box = await b.js(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.getClientRects().length); if (!e) return null;
        let r = e.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 10) { e.scrollIntoView({ block: 'center' }); r = e.getBoundingClientRect(); }
        return { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2 }; })()`);
      if (!box) throw new Error(`nothing to click: ${selector}`);
      return box;
    },
    async hover(selector) {
      const { x, y } = await b.point(selector);
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    },
    async click(selector) {
      await b.frames();
      const { x, y } = await b.point(selector);
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      await b.frames();
    },
    async type(text, gap = KEY_GAP) {
      for (const ch of text) {
        await page.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
        await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        if (gap) await sleep(gap);
      }
    },
    async key(name, mods = "") {
      const [key, code, vk, text] = KEYS[name];
      const modifiers = (mods.includes("alt") ? 1 : 0) | (mods.includes("ctrl") ? 2 : 0) | (mods.includes("shift") ? 8 : 0);
      const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, ...text && !modifiers ? { text } : {} });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
      if (KEY_GAP) await sleep(KEY_GAP);
    },
    async chooseFile(selector, file) {
      await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
      try {
        let timer;
        const opened = new Promise((ok, bad) => { chooser = ok; timer = setTimeout(() => bad(new Error("no file chooser")), 5000); });
        opened.catch(() => {});
        await b.click(selector);
        const { backendNodeId } = await opened;
        clearTimeout(timer);
        await page.send("DOM.setFileInputFiles", { files: [file], backendNodeId });
      } finally {
        chooser = null;
        await page.send("Page.setInterceptFileChooserDialog", { enabled: false });
      }
    },
    async goto(url) {
      await page.send("Page.navigate", { url });
      await sleep(300);
      await b.until("document.readyState === 'complete'", 30000);
    },
    async close() {
      try { await page.send("Browser.close", {}, 5000); } catch {}
      page.close();
      await sleep(1500);
      try { proc.kill(); } catch {}
      for (let i = 0; i < 5; i++) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(1000); } }
    }
  };
  return b;
}

const KEYS = {
  Enter: ["Enter", "Enter", 13, "\r"], Escape: ["Escape", "Escape", 27], Backspace: ["Backspace", "Backspace", 8], End: ["End", "End", 35],
  z: ["z", "KeyZ", 90], y: ["y", "KeyY", 89], f: ["f", "KeyF", 70], k: ["k", "KeyK", 75], s: ["s", "KeyS", 83], o: ["o", "KeyO", 79]
};

let pictureSeed = 0;
function picture() {
  const size = 96, raw = Buffer.alloc((size * 3 + 1) * size);
  const noise = randomBytes(raw.length);
  noise.copy(raw);
  for (let y = 0; y < size; y++) raw[y * (size * 3 + 1)] = 0;
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const file = join(OUT, `picture-${pictureSeed++ % 4}.png`);
  writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
  return file;
}

const HELPERS = `(function () {
  var F = window.__splitpageFormats, S = window.__sharedTest;
  var plain = function (h) { var d = document.createElement('template'); d.innerHTML = h || ''; return d.content.textContent.length; };
  window.__soak = {
    doc: function () { if (S) { var r = S.read(); if (r && r.app && r.app.rows && window.__shared) return r.app; } return F.state(); },
    size: function () { var s = window.__soak.doc(); return { beats: s.rows.length, chars: s.rows.reduce(function (n, r) { return n + plain(r.audioText) + plain(r.visualText); }, 0),
      html: s.rows.reduce(function (n, r) { return n + (r.audioText || '').length + (r.visualText || '').length; }, 0), comments: s.comments.length, tags: s.productionTags.length,
      shots: (s.brollShots || []).length, people: s.people.length, json: JSON.stringify(s).length }; },
    cell: function (n, field) { var row = document.querySelectorAll('#rows .row')[n]; return row && row.querySelector('.cell-editable[data-field="' + field + '"]'); },
    text: function (n, field) { var c = window.__soak.cell(n, field); return c ? c.innerText.replace(/\\u200B/g, '') : null; },
    caret: function (n, field, at) { var c = window.__soak.cell(n, field); c.scrollIntoView({ block: 'center' }); c.focus(); var r = document.createRange();
      if (at === undefined) { r.selectNodeContents(c); r.collapse(false); }
      else { var w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT), t = w.nextNode(); r.setStart(t, Math.min(at, t.data.length)); r.collapse(true); }
      var s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; },
    select: function (n, field, a, b) { var c = window.__soak.cell(n, field); c.scrollIntoView({ block: 'center' }); c.focus(); var t = document.createTreeWalker(c, NodeFilter.SHOW_TEXT).nextNode();
      var r = document.createRange(); r.setStart(t, a); r.setEnd(t, b); var s = getSelection(); s.removeAllRanges(); s.addRange(r); return true; },
    timed: async function (selector) { var e = document.querySelector(selector); if (!e) throw new Error('no ' + selector); var t = performance.now(); e.click();
      await new Promise(function (r) { requestAnimationFrame(function () { setTimeout(r, 0); }); }); return performance.now() - t; },
    storage: async function () {
      var ls = 0; for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); ls += k.length + (localStorage.getItem(k) || '').length; }
      var measure = function (v) { if (v == null) return 1; if (typeof v === 'string') return v.length; if (v instanceof Blob) return v.size;
        if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength; if (typeof v !== 'object') return 8;
        var n = 0; for (var key in v) n += key.length + measure(v[key]); return n; };
      var stores = {}, total = 0;
      for (var info of await indexedDB.databases()) {
        var db = await new Promise(function (ok, bad) { var q = indexedDB.open(info.name); q.onsuccess = function () { ok(q.result); }; q.onerror = bad; });
        for (var name of Array.from(db.objectStoreNames)) {
          var values = await new Promise(function (ok, bad) { var q = db.transaction(name).objectStore(name).getAll(); q.onsuccess = function () { ok(q.result); }; q.onerror = bad; });
          var bytes = values.reduce(function (n, v) { return n + measure(v); }, 0); total += bytes; stores[info.name + '/' + name] = [values.length, bytes];
        }
        db.close();
      }
      var est = await navigator.storage.estimate();
      return { localStorage: ls, idbBytes: total, stores: stores, estimate: est.usage };
    }
  };
  return true;
})()`;

const stats = values => {
  const s = [...values].sort((a, b) => a - b);
  const at = q => s.length ? +s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)].toFixed(1) : null;
  return { median: at(0.5), p95: at(0.95), n: s.length };
};

async function fillHistory(data, script, count) {
  const { claimWriter, openWriter } = await import("../collab-server/storage.ts");
  const { updateJournal } = await import("../collab-server/update-journal.ts");
  const { historyStorage } = await import("../collab-server/history-storage.ts");
  const f = await import("../src/adapters/collab/format4/index.ts");
  const Y = await import("yjs");
  const lock = claimWriter(data), db = openWriter(data), clock = Date.now, now = clock();
  try {
    const history = historyStorage(db, updateJournal(db));
    const session = f.createFormat4Session(Uint8Array.from(history.load(script)), 4001);
    for (let i = 0; i < count; i++) {
      const back = count - 1 - i, id = `r${i % 6 + 1}`;
      f.insertText(session, id, 0, "word ");
      f.deleteText(session, id, 0, 4);
      Date.now = () => now - Math.floor(back / 1000) * 86_400_000 - (back % 1000) * 10_000 - 60_000;
      history.store(script, session.doc, Y.encodeStateAsUpdate(session.doc), new Set(["Editor"]), false, 0);
    }
    session.doc.destroy();
  } finally {
    Date.now = clock;
    db.close();
    lock.close();
  }
}

async function startRelay(origin, state, versions = 0) {
  const data = mkdtempSync(join(tmpdir(), "soak-relay-"));
  const port = await freePort(), inspect = await freePort(), secret = randomBytes(32).toString("base64url");
  const launch = () => {
    const started = spawn(process.execPath, [`--inspect=127.0.0.1:${inspect}`, join(REPO, "collab-server", "main.ts")], {
      env: { ...process.env, SPLITPAGE_DATA_DIR: data, SPLITPAGE_PORT: String(port), SPLITPAGE_ALLOWED_ORIGINS: origin,
        SPLITPAGE_DEPLOYMENT_ID: "soak", SPLITPAGE_MANAGEMENT_SECRET: secret }, stdio: ["ignore", "pipe", "pipe"]
    });
    started.stdout.on("data", d => appendFileSync(join(OUT, "relay.log"), d));
    started.stderr.on("data", d => appendFileSync(join(OUT, "relay.log"), d));
    return started;
  };
  let child = launch();
  let reply;
  for (let i = 0; i < 100 && !reply; i++) {
    await sleep(200);
    try {
      reply = await fetch(`http://127.0.0.1:${port}/api/scripts`, { method: "POST", body: state, headers: { Authorization: `Bearer ${secret}`,
        "Idempotency-Key": randomUUID(), "Splitpage-Content-SHA256": createHash("sha256").update(state).digest("hex") } });
    } catch {}
  }
  if (!reply?.ok) throw new Error(`relay did not create the script: ${reply?.status}`);
  const created = await reply.json();
  if (versions) {
    const gone = new Promise(r => child.once("exit", r));
    child.kill();
    await gone;
    await fillHistory(data, created.scriptId, versions);
    child = launch();
    for (let i = 0; i < 100; i++) {
      await sleep(200);
      try { await fetch(`http://127.0.0.1:${port}/`); break; } catch {}
    }
  }
  const target = (await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json())[0];
  const debug = await cdp(target.webSocketDebuggerUrl);
  return {
    port, created,
    async measure() {
      await debug.send("HeapProfiler.collectGarbage");
      await debug.send("HeapProfiler.collectGarbage");
      const r = await debug.send("Runtime.evaluate", { expression: "JSON.stringify(process.memoryUsage())", returnByValue: true });
      const memory = JSON.parse(r.result.value);
      const db = readdirSync(data, { recursive: true }).map(f => join(data, f)).filter(f => statSync(f).isFile())
        .map(f => [f.slice(data.length + 1), statSync(f).size]);
      return { rss: memory.rss, heapUsed: memory.heapUsed, external: memory.external, dbBytes: db.reduce((n, [, s]) => n + s, 0), files: Object.fromEntries(db) };
    },
    async close() {
      debug.close();
      child.kill();
      await sleep(1500);
      try { rmSync(data, { recursive: true, force: true }); } catch {}
    }
  };
}

async function sharedSeed() {
  const { documentToFormat4 } = await import("../src/adapters/collab/format4/convert.ts");
  const { cells } = await import("../tests/adapters/collab/native/helpers.ts");
  const { structureScript } = await import("../tests/adapters/collab/native/structure-harness.ts");
  const audio = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`r${i + 1}`,
    `Narration for beat ${i + 1}. Leave enough words for this beat to take its place in the rundown.`]));
  const visual = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`r${i + 1}`, `Picture notes for beat ${i + 1}.`]));
  return Buffer.from(documentToFormat4(structureScript(audio, visual), cells));
}

const server = await staticServer();
let relay, main, peer, peerStop = false, peerLoop;
const failures = {};

async function enterShared(b, token, extra = {}) {
  const entry = JSON.stringify({ deployment: "soak", script: relay.created.scriptId, relayUrl: `ws://127.0.0.1:${relay.port}`, invitation: { token, ...extra } });
  await b.js(`(async () => { for (let i = 0; i < 100; i++) { const r = await __sharedTest.enterRetained(${entry}); if (r.ok) return; if (r.reason !== 'opening-pending') throw new Error(r.reason); await new Promise(n => setTimeout(n, 100)); } throw new Error('opening-pending'); })()`);
  await b.js("window.__shared = true");
  await b.until("document.querySelector('[data-connection]')?.textContent === 'Connected' && document.querySelector('#rows .row')");
}

const enterMain = () => enterShared(main, relay.created.owner.token, { guestLinkToken: relay.created.guest.token, accountLevel: "owner" });

async function boot(b) {
  await b.goto(`${server.origin}/index.html`);
  await b.until("window.__splitpageFormats && document.querySelector('#rows .row')");
  await b.js(PROBE);
  await b.js(SCALE);
  await b.js(HELPERS);
}

async function setup() {
  main = await openBrowser("main");
  await boot(main);
  await sleep(1500);
  if (SETUP === "B") {
    await main.goto(`${server.origin}/index.html?newtab=1`);
    await main.until("document.getElementById('newtab-page') && !document.getElementById('newtab-page').hidden");
    await main.click('[data-newtab-action="long-demo"]');
    await main.until("document.querySelectorAll('#rows .row').length === 30");
    await main.js(PROBE);
    await main.js(SCALE);
    await main.js(HELPERS);
    await main.js("__perfScale.open('soak', 10)", 120000);
    await main.until("document.querySelectorAll('#rows .row').length === 300", 60000);
  }
  if (SETUP === "C") {
    relay = await startRelay(server.origin, await sharedSeed());
    await main.js("localStorage.setItem('splitpage-comment-author', 'First Editor')");
    await enterMain();
    peer = await openBrowser("peer");
    await boot(peer);
    await peer.js("localStorage.setItem('splitpage-comment-author', 'Peer Editor')");
    await enterShared(peer, relay.created.guest.token);
    peerLoop = cowrite();
  } else {
    await main.js("__pick = 'other.splitpage'; (async () => { const s = JSON.parse(JSON.stringify(__splitpageFormats.state())); __disk['other.splitpage'] = { body: JSON.stringify({ schema: 2, title: 'Other script', paragraphsDecided: true, rows: [{ id: 'o1', audioText: 'The other script.', visualText: 'Other.' }] }), at: 1000 }; })()");
    await main.js("__pick = 'first.splitpage'");
    await main.key("s", "ctrl");
    await main.until("__disk['first.splitpage'] && __disk['first.splitpage'].body.length > 100", 30000);
  }
  await sleep(2000);
}

let peerKeys = 0;
async function cowrite() {
  const text = " The co-writer keeps going with another thought.";
  while (!peerStop) {
    try {
      await peer.js("__soak.caret(4, 'audioText')");
      for (const ch of text) { if (peerStop) return; await peer.type(ch, 90); peerKeys++; }
      await sleep(400);
      for (let i = 0; i < text.length; i++) { if (peerStop) return; await peer.key("Backspace"); peerKeys++; await sleep(60); }
    } catch (error) {
      note(`co-writer: ${error.message.split("\n")[0]}`);
      await sleep(2000);
    }
  }
}

async function backspaceTo(n, field, want) {
  for (let i = 0; i < 120; i++) {
    const now = await main.js(`__soak.text(${n}, '${field}')`);
    if (now === want || now === null || now.length < want.length) return;
    await main.key("Backspace");
    await main.frames();
  }
  throw new Error("text would not come back");
}

const rowsCount = "document.querySelectorAll('#rows .row').length";

async function cycle(index) {
  const dump = () => main.js("JSON.stringify(__soak.doc().rows.map(r => [r.audioText, r.visualText]))");
  let seen = args.trace ? await dump() : "";
  const step = async (name, run) => {
    if (!STEPS.has(name)) return;
    try {
      await run();
      if (args.trace) {
        const now = await dump();
        if (now !== seen) { const a = JSON.parse(seen), b = JSON.parse(now); note(`after ${name}: ${a.length} to ${b.length} rows ${JSON.stringify(b.map((r, i) => JSON.stringify(r) === JSON.stringify(a[i]) ? null : [i, a[i], r]).filter(Boolean).slice(0, 2))}`); }
        seen = now;
      }
    } catch (error) {
      failures[name] = (failures[name] ?? 0) + 1;
      if (failures[name] <= 3) note(`cycle ${index} step ${name}: ${error.message.split("\n")[0]}`);
      for (let i = 0; i < 3; i++) await main.key("Escape");
      if (await main.js("document.body.className.includes('ws-sheet') || document.body.className.includes('writer-flow-open')")) await main.click("#btn-split");
    }
  };
  const at = await main.js(`Math.min(${index % 7} * 3, ${rowsCount} - 4)`);
  const first = SETUP === "B" ? Math.max(0, at) : 0, second = first + 1;
  const before = [await main.js(`__soak.text(${first}, 'audioText')`), await main.js(`__soak.text(${second}, 'audioText')`)];
  const one = " Here is one more thought for this beat.", two = " And a second one lands here too.";
  await step("type", async () => {
    await main.js(`__soak.caret(${first}, 'audioText')`);
    await main.type(one);
    await main.js(`__soak.caret(${second}, 'audioText')`);
    await main.type(two);
  });
  await step("delete", async () => {
    await main.js(`__soak.caret(${first}, 'audioText')`);
    await backspaceTo(first, "audioText", before[0]);
  });
  await step("undoredo", async () => {
    await main.key("z", "ctrl");
    await main.frames();
    await main.key("y", "ctrl");
    await main.frames();
  });
  await step("split", async () => {
    const count = await main.js(rowsCount);
    await main.js(`__soak.caret(${second}, 'audioText', __soak.cell(${second}, 'audioText').textContent.indexOf(' ', 8) + 1)`);
    await main.key("Enter", "alt");
    await main.until(`${rowsCount} === ${count + 1}`, 5000);
    if (SETUP === "C") {
      await main.key("z", "ctrl");
      await main.until(`${rowsCount} === ${count}`, 5000);
      return;
    }
    const made = await main.js(`document.querySelectorAll('#rows .row')[${second + 1}].dataset.id`);
    await main.click("#btn-write");
    await main.until("document.querySelector('#writer-doc .wr-beat')");
    await main.js(`(() => { const w = document.querySelector('#writer-doc'); w.focus(); const beat = w.querySelector('.wr-beat[data-id="${made}"]'); beat.scrollIntoView({ block: 'center' });
      const t = document.createTreeWalker(beat, NodeFilter.SHOW_TEXT).nextNode(); const r = document.createRange(); r.setStart(t || beat, 0); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);
    await main.frames();
    await main.key("Backspace", "alt");
    await main.frames();
    await main.click("#btn-split");
    await main.until(`${rowsCount} === ${count}`, 5000);
  });
  await step("tag", async () => {
    const had = await main.js(`__soak.text(${first}, 'audioText')`);
    await main.js(`__soak.caret(${first}, 'audioText')`);
    await main.type(" [Lamp]");
    await main.until(`__soak.cell(${first}, 'audioText').querySelector('[data-tag-name="Lamp"]')`, 5000);
    await backspaceTo(first, "audioText", had);
  });
  await step("comment", async () => {
    const had = await main.js("__soak.doc().comments.length");
    await main.js(`__soak.select(${first}, 'audioText', 0, 3)`);
    await sleep(450);
    await main.click(`#rows .row:nth-of-type(${first + 1}) .audio-cell [data-cmd="comment"]`).catch(async () => {
      await main.js(`__soak.cell(${first}, 'audioText').closest('.field-wrap').querySelector('[data-cmd="comment"]').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    });
    await main.until("!document.getElementById('comment-modal').hidden", 5000);
    await main.type("Check this line.");
    await main.click("#comment-post");
    await main.until(`__soak.doc().comments.length === ${had + 1}`, 5000);
    const id = await main.js("__soak.doc().comments.at(-1).id");
    if (!await main.js("document.body.className.includes('panel-open')")) await main.click("#btn-sidekick");
    await sleep(350);
    await main.click('.sidekick-tab[data-sidekick-tab="comments"]');
    await main.until(`document.querySelector('#comments-list .comment-card[data-id="${id}"]')?.getClientRects().length`, 5000);
    await sleep(450);
    await main.click(`#comments-list .comment-card[data-id="${id}"] [data-action="comment-menu"]`);
    await main.click('#comments-list [data-action="delete-comment"]');
    if (await main.js("!!document.querySelector('#comments-list [data-action=\"delete-comment\"]')?.getClientRects().length")) await main.click('#comments-list [data-action="delete-comment"]');
    await main.until(`__soak.doc().comments.length === ${had}`, 5000);
    if (await main.js("document.body.className.includes('panel-open')")) await main.click("#btn-sidekick");
  });
  await step("broll", async () => {
    const had = await main.js(`__soak.text(${first}, 'visualText')`);
    await main.js(`__soak.caret(${first}, 'visualText')`);
    await main.key("Enter");
    await main.type("B-roll: hands on the dial");
    await main.frames();
    await backspaceTo(first, "visualText", had);
  });
  await step("picture", async () => {
    const row = `#rows .row:nth-of-type(${first + 1}) .visual-media`;
    const sel = await main.js(`'#rows .visual-media[data-id="' + document.querySelectorAll('#rows .row')[${first}].dataset.id + '"]'`);
    await main.chooseFile(`${sel} [data-action="image-add"]`, picture());
    await main.until(`document.querySelector('${sel} img')`, 10000);
    await main.hover(`${sel} img`);
    await main.js(`document.querySelector('${sel} [data-action="image-remove"]').click()`);
    await main.until(`!document.querySelector('${sel} img')`, 10000);
    return row;
  });
  await step("tabs", async () => {
    await main.click("#btn-write");
    await main.click("#btn-split");
    await main.click("#btn-production");
    for (const view of ["overview", "items", "shoot"]) await main.click(`[role="tab"][data-view-id="${view}"]`);
    await main.click("#btn-post");
    await main.click("#btn-packaging");
    await main.click("#btn-flow-present");
    await main.until("document.getElementById('prompter').getClientRects().length", 5000);
    await sleep(200);
    await main.key("Escape");
    await main.until("!document.getElementById('prompter').getClientRects().length", 5000);
    await main.click("#btn-split");
  });
  await step("commandmenu", async () => {
    await main.key("k", "ctrl");
    await main.until("!document.getElementById('cmdk').hidden", 5000);
    await main.type("find");
    await main.key("Escape");
    await main.until("document.getElementById('cmdk').hidden", 5000);
  });
  await step("find", async () => {
    await main.key("f", "ctrl");
    await main.until("!document.getElementById('findbar').hidden", 5000);
    await main.type("the");
    await main.key("Enter");
    await main.key("Escape");
    await main.until("document.getElementById('findbar').hidden", 5000);
  });
  await step("settings", async () => {
    await main.click("#btn-file");
    await main.click('#file-menu [data-file-action="settings"]');
    await main.until("!document.getElementById('settings-modal').hidden", 5000);
    await main.key("Escape");
    await main.until("document.getElementById('settings-modal').hidden", 5000);
  });
  await step("history", async () => {
    await main.click("#btn-file");
    await main.click('#file-menu [data-file-action="history"]');
    await main.until("document.getElementById('history-close').getClientRects().length", 5000);
    await sleep(200);
    await main.click("#history-close");
  });
  await step("panels", async () => {
    if (!await main.js("document.body.className.includes('panel-open')")) await main.click("#btn-sidekick");
    await sleep(300);
    for (const tab of ["comments", "beat"]) await main.click(`.sidekick-tab[data-sidekick-tab="${tab}"]`);
    await main.click("#beat-panel-close").catch(() => main.click("#btn-sidekick"));
  });
  for (const [n, want] of [[second, before[1]], [first, before[0]]]) {
    if (!STEPS.has("type")) break;
    await step("type", async () => {
      await main.js(`__soak.caret(${n}, 'audioText')`);
      await backspaceTo(n, "audioText", want);
    });
  }
  await step("save", async () => {
    await main.key("s", "ctrl");
    await sleep(150);
  });
  if (index % REOPEN_EVERY === 0) await step("reopen", async () => {
    if (SETUP === "C") {
      await main.js("__sharedTest.leave().then(r => { window.__shared = false; return r.ok; })");
    }
    await main.js("__pick = 'other.splitpage'");
    if (SETUP === "C") await main.js("__disk['other.splitpage'] = __disk['other.splitpage'] || { body: JSON.stringify({ schema: 2, title: 'Other script', paragraphsDecided: true, rows: [{ id: 'o1', audioText: 'The other script.', visualText: 'Other.' }] }), at: 1000 }");
    await main.key("o", "ctrl");
    await main.until("__splitpageFormats.state().title === 'Other script'", 30000);
    await main.js("__pick = 'first.splitpage'");
    if (SETUP === "C") await enterMain();
    else {
      await main.key("o", "ctrl");
      await main.until("__splitpageFormats.state().title !== 'Other script'", 60000);
    }
    await main.frames();
  });
}

async function heapMB() {
  await main.page.send("HeapProfiler.collectGarbage");
  await main.page.send("HeapProfiler.collectGarbage");
  return +((await main.page.send("Performance.getMetrics")).metrics.find(m => m.name === "JSHeapUsedSize").value / 1048576).toFixed(2);
}

async function probeLimits() {
  const texts = () => main.js("__soak.text(0, 'audioText') + '|' + __soak.text(1, 'audioText')");
  const start = await texts();
  for (let i = 0; i < 150; i++) for (const n of [0, 1]) {
    await main.js(`__soak.caret(${n}, 'audioText')`);
    await main.type(" w");
  }
  let pressed = 0, last = await texts();
  while (pressed < 800) {
    await main.key("z", "ctrl");
    await main.frames();
    const now = await texts();
    if (now === last) break;
    last = now;
    pressed++;
  }
  note(`undo: 300 separate edits, ${pressed} undo presses changed the text, back to the start: ${last === start}`);
  for (let round = 0; round < 3; round++) {
    const before = await heapMB();
    await main.js("__soak.caret(0, 'audioText')");
    const had = await main.js("__soak.text(0, 'audioText')");
    for (let i = 0; i < 40; i++) {
      await main.type(" a sentence of about fifty characters for one go.", 0);
      for (let j = 0; j < 50; j++) await main.page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await main.frames();
    }
    note(`typing: 2000 characters typed and 2000 removed, heap ${before} -> ${await heapMB()} MB, text restored ${await main.js("__soak.text(0, 'audioText')") === had}`);
  }
  STEPS.clear();
  for (const name of ["save", "reopen"]) STEPS.add(name);
  for (let i = 1; i <= 65; i++) {
    await main.js("__soak.caret(0, 'audioText')");
    await main.type(` v${i}`);
    await cycle(i * REOPEN_EVERY);
    if (i % 5 === 0) note(`history: ${i} saves and reopens, stores ${JSON.stringify((await main.js("__soak.storage()")).stores["splitpage-history/bodies"])}`);
  }
}

async function historyRun(count) {
  relay = await startRelay(server.origin, await sharedSeed(), count);
  main = await openBrowser("main");
  await boot(main);
  await enterMain();
  await sleep(3000);
  const memory = async () => {
    const heap = await heapMB();
    const metrics = (await main.page.send("Performance.getMetrics")).metrics;
    return { heapMB: heap, nodes: metrics.find(m => m.name === "Nodes").value, listeners: metrics.find(m => m.name === "JSEventListeners").value };
  };
  const listRequest = async () => {
    const at = performance.now();
    const reply = await fetch(`http://127.0.0.1:${relay.port}/api/scripts/${encodeURIComponent(relay.created.scriptId)}/history/v1`,
      { headers: { Authorization: `Bearer ${relay.created.owner.token}`, Origin: server.origin } });
    const body = Buffer.from(await reply.arrayBuffer());
    return { status: reply.status, bytes: body.length, ms: +(performance.now() - at).toFixed(0), cuts: JSON.parse(body).cuts?.length };
  };
  const scrollOnce = async () => {
    const box = await main.js(`(() => { let e = document.querySelector(".history-card"); while (e && !(e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
      if (!e) return null; e.scrollTop = 0; const r = e.getBoundingClientRect(); window.__scroller = e; return { x: r.left + r.width / 2, y: r.top + r.height / 2, height: e.scrollHeight }; })()`);
    if (!box) return null;
    await main.frames();
    await main.js("window.__scrolled = null; window.__scroller.addEventListener('scroll', () => { const at = performance.now(); requestAnimationFrame(() => setTimeout(() => { window.__scrolled = at; }, 0)); }, { once: true }); window.__wheelAt = performance.now(); 1");
    await main.page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: 400 });
    await main.until("window.__scrolled !== null", 30000);
    return { ms: await main.js("Math.round(window.__scrolled - window.__wheelAt)"), height: box.height };
  };
  const requests = [];
  for (let i = 0; i < 3; i++) requests.push(await listRequest());
  const result = { versions: count, requests, before: await memory(), opens: [] };
  for (let round = 0; round < 3; round++) {
    await main.click("#btn-file");
    await main.until("document.querySelector('#file-menu [data-file-action=\"history\"]')?.getClientRects().length", 5000);
    const profiled = args.profile && round === 0;
    if (profiled) { await main.page.send("Profiler.enable"); await main.page.send("Profiler.start"); }
    const open = await main.js(`new Promise((done, fail) => {
      const tasks = [], watch = new PerformanceObserver(list => tasks.push(...list.getEntries()));
      watch.observe({ type: "longtask" });
      const start = performance.now();
      document.querySelector('#file-menu [data-file-action="history"]').click();
      const look = () => {
        if (document.querySelector(".history-card")) {
          requestAnimationFrame(() => setTimeout(() => {
            const shown = performance.now() - start;
            setTimeout(() => {
              tasks.push(...watch.takeRecords());
              watch.disconnect();
              done({ shownMs: Math.round(shown), longestTaskMs: Math.round(Math.max(0, ...tasks.map(t => t.duration))),
                cards: document.querySelectorAll(".history-card").length, visibleCards: [...document.querySelectorAll(".history-card")].filter(c => c.checkVisibility()).length });
            }, 300);
          }, 0));
        } else if (performance.now() - start > 120000) fail(new Error("no list"));
        else setTimeout(look, 4);
      };
      look();
    })`, 180000);
    if (profiled) writeFileSync(join(OUT, "open.cpuprofile"), JSON.stringify((await main.page.send("Profiler.stop")).profile));
    open.scroll = await scrollOnce();
    open.group = await main.js(`new Promise(done => {
      const biggest = [...document.querySelectorAll("details:not([open])")].filter(d => d.querySelector(".history-card") && d.querySelector("summary").checkVisibility())
        .sort((a, b) => b.querySelectorAll(".history-card").length - a.querySelectorAll(".history-card").length)[0];
      if (!biggest) return done(null);
      const start = performance.now();
      biggest.querySelector("summary").click();
      requestAnimationFrame(() => setTimeout(() => done({ ms: Math.round(performance.now() - start), cards: biggest.querySelectorAll(".history-card").length }), 0));
    })`, 120000);
    open.all = await main.js(`new Promise(done => {
      const start = performance.now();
      for (const d of document.querySelectorAll("details")) if (d.querySelector(".history-card")) d.open = true;
      requestAnimationFrame(() => setTimeout(() => done({ ms: Math.round(performance.now() - start),
        visible: [...document.querySelectorAll(".history-card")].filter(c => c.checkVisibility()).length }), 0));
    })`, 180000);
    open.allScroll = await scrollOnce();
    open.memory = await memory();
    await main.click("#history-close");
    await sleep(1500);
    open.closed = await memory();
    open.closedCards = await main.js("document.querySelectorAll('.history-card').length");
    result.opens.push(open);
    note(JSON.stringify(open));
  }
  writeFileSync(join(OUT, "history.json"), JSON.stringify(result, null, 2));
  note(JSON.stringify({ versions: count, requests, before: result.before }));
}

async function measure(index, started) {
  for (let i = 0; i < 3; i++) await main.key("Escape");
  if (await main.js("document.body.className.includes('panel-open')")) await main.click("#btn-sidekick");
  await main.click("#btn-split");
  await main.js("(document.activeElement && document.activeElement.blur(), scrollTo(0, 0), true)");
  await sleep(LIGHT ? 500 : 2500);
  await main.page.send("HeapProfiler.collectGarbage");
  await sleep(300);
  await main.page.send("HeapProfiler.collectGarbage");
  const metrics = Object.fromEntries((await main.page.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  const size = await main.js("__soak.size()");
  const storage = await main.js("__soak.storage()", 120000);
  const had = await main.js("__soak.text(1, 'audioText')");
  await main.js("__soak.caret(1, 'audioText')");
  await main.js("__perf.reset()");
  if (!LIGHT) await main.type(" measuring the keys.", 60);
  await sleep(200);
  for (let i = 0; i < (LIGHT ? 0 : 20); i++) { await main.key("Backspace"); await sleep(60); }
  await sleep(300);
  const taken = JSON.parse((await main.js("__perf.take('k')")).slice(5));
  if (await main.js("__soak.text(1, 'audioText')") !== had) failures.measure = (failures.measure ?? 0) + 1;
  const tabs = {};
  for (let round = 0; round < (LIGHT ? 0 : 3); round++) {
    for (const id of ["btn-write", "btn-production", "btn-post", "btn-packaging", "btn-split"]) {
      (tabs[id] ??= []).push(await main.js(`__soak.timed('#${id}')`));
      await sleep(250);
    }
  }
  const row = {
    cycle: index, minutes: +((Date.now() - started) / 60000).toFixed(1),
    heapMB: +(metrics.JSHeapUsedSize / 1048576).toFixed(2), nodes: metrics.Nodes, listeners: metrics.JSEventListeners,
    documents: metrics.Documents, frames: metrics.Frames, keys: stats(taken.latencies), longTasks: taken.longTasks,
    tabs: Object.fromEntries(Object.entries(tabs).map(([k, v]) => [k.slice(4), stats(v).median])),
    tabMedian: stats(Object.values(tabs).flat()).median, size, storage, freeMB: Math.round(freemem() / 1048576),
    errors: await main.js("__soakErrors.slice(0, 5)"), failures: { ...failures }, ...peer ? { peerKeys, relay: await relay.measure() } : {}
  };
  appendFileSync(join(OUT, "samples.jsonl"), JSON.stringify(row) + "\n");
  note(`cycle ${index} ${row.minutes}min heap ${row.heapMB} nodes ${row.nodes} listeners ${row.listeners} key ${row.keys.median}/${row.keys.p95} tab ${row.tabMedian} beats ${size.beats} chars ${size.chars} free ${row.freeMB}MB`);
  if (SNAPSHOTS.has(index)) await snapshot(index);
}

async function snapshot(index) {
  const chunks = [];
  main.page.on("HeapProfiler.addHeapSnapshotChunk", p => chunks.push(p.chunk));
  await main.page.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false }, 300000);
  writeFileSync(join(OUT, `cycle-${index}.heapsnapshot`), chunks.join(""));
}

if (args.versions) {
  try {
    await historyRun(Number(args.versions));
  } finally {
    await main?.close();
    await relay?.close();
    server.close();
  }
  process.exit(0);
}

const started = Date.now();
try {
  await setup();
  note(`setup ${SETUP} steps ${[...STEPS].join(",")}`);
  if (args.probe) { await probeLimits(); await main.close(); server.close(); process.exit(0); }
  await measure(0, started);
  let index = 0;
  while (index < CYCLES && Date.now() - started < MINUTES * 60000) {
    index++;
    for (let i = 0; i < 24 && freemem() < FLOOR_MB * 1048576; i++) await sleep(5000);
    await cycle(index);
    if (index % EVERY === 0) await measure(index, started);
  }
  if (index % EVERY !== 0) await measure(index, started);
  note(`done ${index} cycles, failures ${JSON.stringify(failures)}`);
} catch (error) {
  note(`stopped: ${error.stack}`);
  process.exitCode = 1;
} finally {
  peerStop = true;
  await peerLoop;
  await peer?.close();
  await main?.close();
  await relay?.close();
  server.close();
}
