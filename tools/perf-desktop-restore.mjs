import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { cpus, freemem, release, tmpdir, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isMain } from "./main-module.mjs";
import { median } from "./perf-stats.mjs";

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEADLINE_MS = 60_000;
const REPLY_MS = 30_000;
const STOP_MS = 15_000;
const SETTLE_MS = 8_000;
const PROFILES = ["fresh", "used"];
const live = new Set();
const pause = ms => new Promise(done => setTimeout(done, ms));
const hexId = () => randomBytes(16).toString("hex");
export const sha256 = data => createHash("sha256").update(data).digest("hex");

export function processTree(rows, root) {
  const children = Map.groupBy(rows, row => row.parent);
  const found = [];
  const queue = rows.filter(row => row.pid === root);
  const seen = new Set();
  while (queue.length) {
    const row = queue.shift();
    if (seen.has(row.pid)) continue;
    seen.add(row.pid);
    found.push(row);
    queue.push(...(children.get(row.pid) ?? []).filter(child => child.started >= row.started));
  }
  return found;
}

export function privateMemory(tree) {
  const mib = bytes => +(bytes / 1024 / 1024).toFixed(1);
  const renderers = tree.filter(row => /--type=renderer/.test(row.command ?? ""));
  const sum = rows => rows.reduce((total, row) => total + row.privateBytes, 0);
  return { totalMiB: mib(sum(tree)), rendererMiB: mib(sum(renderers)), processes: tree.length, renderers: renderers.length };
}

export function sessionState(files, activeIndex) {
  const tabs = files.map(file => ({
    tabId: file.tabId, source: { kind: "file", absPath: file.path }, lastKnownTitle: file.title
  }));
  return {
    version: 2,
    windows: [{ windowId: hexId(), bounds: null, maximized: false, activeTabId: tabs[activeIndex].tabId, tabs }],
    recents: []
  };
}

export function summarize(samples) {
  const groups = Map.groupBy(samples, sample => [sample.build, sample.tabs, sample.profile].join("|"));
  const middle = values => values.length ? +median(values).toFixed(1) : null;
  return [...groups.values()].map(group => {
    const { build, tabs, profile } = group[0];
    const pick = read => group.map(read).filter(value => typeof value === "number");
    return {
      build, tabs, profile, runs: group.length,
      editableMs: middle(pick(sample => sample.editableMs)),
      restMiB: middle(pick(sample => sample.rest?.totalMiB)),
      visitedMiB: middle(pick(sample => sample.visited?.totalMiB)),
      renderersAtRest: middle(pick(sample => sample.rest?.renderers)),
      firstSwitchMs: middle(pick(sample => sample.switches?.[0])),
      allSwitchesMs: middle(group.flatMap(sample => sample.switches ?? [])),
      secondSwitchMs: middle(group.flatMap(sample => sample.revisits ?? []))
    };
  });
}

export async function processRows() {
  const script = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid=$_.ProcessId; parent=$_.ParentProcessId;" +
    " started=$_.CreationDate.Ticks.ToString(); cpuMs=([double]$_.UserModeTime+[double]$_.KernelModeTime)/10000;" +
    " privateBytes=[long]$_.PrivatePageCount; command=$_.CommandLine } } | ConvertTo-Json -Compress";
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { maxBuffer: 64 * 1024 * 1024, timeout: DEADLINE_MS, windowsHide: true });
  return [JSON.parse(stdout)].flat();
}

async function cpuLoad() {
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average"], { timeout: DEADLINE_MS });
  return Number(stdout.trim());
}

async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => { server.once("error", fail); server.listen(0, "127.0.0.1", done); });
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}

export async function until(read, what) {
  const deadline = Date.now() + DEADLINE_MS;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) { last = error; }
    await pause(10);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
}

export function killTree(pid) {
  spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: STOP_MS });
}

async function fetchJson(url) {
  return (await fetch(url, { signal: AbortSignal.timeout(5_000) })).json();
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    const limit = setTimeout(() => { socket.close(); fail(new Error("CDP connection got no reply")); }, REPLY_MS);
    socket.addEventListener("open", () => { clearTimeout(limit); done(); }, { once: true });
    socket.addEventListener("error", () => { clearTimeout(limit); fail(new Error("CDP connection failed")); }, { once: true });
  });
  const waiting = new Map();
  let nextId = 0;
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    const entry = waiting.get(message.id);
    if (!entry) return;
    waiting.delete(message.id);
    if (message.error) entry.fail(new Error(message.error.message));
    else entry.done(message.result);
  });
  socket.addEventListener("close", () => { for (const entry of waiting.values()) entry.fail(new Error("CDP closed")); waiting.clear(); });
  const send = (method, params = {}) => new Promise((done, fail) => {
    const id = ++nextId;
    const limit = setTimeout(() => { waiting.delete(id); fail(new Error(`${method} got no reply`)); }, REPLY_MS);
    waiting.set(id, { done: value => { clearTimeout(limit); done(value); }, fail: error => { clearTimeout(limit); fail(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    async evaluate(expression) {
      const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value;
    },
    close: () => socket.close()
  };
}

const editable = title => `(async () => {
  const wanted = ${JSON.stringify(title)};
  const ready = () => window.__splitpageFormats?.state()?.title === wanted &&
    !!document.querySelector('#rows .cell-editable[contenteditable="true"]');
  const end = performance.now() + 20000;
  while (!ready()) {
    if (performance.now() > end) return null;
    await new Promise(done => setTimeout(done, 4));
  }
  document.querySelector("#rows").getBoundingClientRect();
  await new Promise(done => setTimeout(done, 0));
  return Date.now();
})()`;

export async function launch(electron, desktop, userData, {
  entry = desktop, env = {}, args = [], refreshPages = false, stderr = "ignore"
} = {}) {
  const port = await freePort();
  const started = Date.now();
  const launchEnv = { ...process.env, ...env, SPLITPAGE_USER_DATA: userData, SPLITPAGE_TEST: "1", SPLITPAGE_NO_UPDATE_CHECK: "1" };
  delete launchEnv.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [entry, `--remote-debugging-port=${port}`, ...args], {
    env: launchEnv,
    stdio: ["ignore", "ignore", stderr], windowsHide: true
  });
  if (!child.pid) await new Promise((_, fail) => child.once("error", fail));
  live.add(child.pid);
  const exited = new Promise(done => child.once("exit", () => { live.delete(child.pid); done(); }));
  const stopLimit = () => delay(STOP_MS, false, { ref: false });
  const targets = () => fetchJson(`http://127.0.0.1:${port}/json`);
  const pages = new Map();
  async function page(tabId) {
    if (!refreshPages && pages.has(tabId)) return pages.get(tabId).cdp;
    const target = await until(async () => (await targets()).find(item =>
      item.type === "page" && item.url.startsWith("splitpage://app/") &&
      new URL(item.url).searchParams.get("tab") === tabId), `tab ${tabId}`);
    const cached = pages.get(tabId);
    if (cached?.id === target.id) return cached.cdp;
    cached?.cdp.close();
    const cdp = await connect(target.webSocketDebuggerUrl);
    pages.set(tabId, { id: target.id, cdp });
    return cdp;
  }
  return {
    child, started, page, targets,
    async crash() {
      killTree(child.pid);
      return Promise.race([exited.then(() => true), stopLimit()]);
    },
    openTabs: async () => (await targets()).filter(item => item.type === "page" && item.url.startsWith("splitpage://app/")).length,
    async stop(requestQuit) {
      try {
        if (requestQuit) {
          await Promise.race([requestQuit(), exited, stopLimit()]);
        } else if (child.exitCode === null && child.signalCode === null) {
          const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
          const browser = await connect(version.webSocketDebuggerUrl);
          try { await Promise.race([browser.send("Browser.close"), exited, stopLimit()]); }
          finally { browser.close(); }
        }
      } catch { }
      for (const { cdp } of pages.values()) cdp.close();
      const clean = await Promise.race([exited.then(() => true), stopLimit()]);
      if (!clean) {
        killTree(child.pid);
        await Promise.race([exited, stopLimit()]);
      }
      return clean;
    }
  };
}

async function waitEditable(app, file) {
  const at = await until(async () => (await app.page(file.tabId)).evaluate(editable(file.title)), `${file.title} to be editable`);
  return at;
}

async function activate(app, from, to) {
  const caller = await app.page(from.tabId);
  const began = Date.now();
  await caller.evaluate(`window.splitpageDesktop.__testShell("activateTab", ${JSON.stringify({ tabId: to.tabId })})`);
  return await waitEditable(app, to) - began;
}

async function memoryNow(app) {
  return privateMemory(processTree(await processRows(), app.child.pid));
}

async function measure({ electron, build, files, userData, profile, full }) {
  const activeIndex = files.length - 1;
  const active = files[activeIndex];
  await writeFile(join(userData, "desktop-state.json"), JSON.stringify(sessionState(files, activeIndex)));
  const load = await cpuLoad();
  const app = await launch(electron, build.desktop, userData);
  const sample = { build: build.name, tabs: files.length, profile, loadPercent: load, freeMiB: Math.round(freemem() / 1024 / 1024) };
  try {
    sample.editableMs = await waitEditable(app, active) - app.started;
    if (full) {
      await pause(SETTLE_MS);
      sample.pagesAtRest = await app.openTabs();
      sample.rest = await memoryNow(app);
      const others = files.slice(0, activeIndex);
      let from = active;
      sample.switches = [];
      for (const file of others) {
        sample.switches.push(await activate(app, from, file));
        from = file;
      }
      sample.revisits = [];
      for (const file of others) {
        sample.revisits.push(await activate(app, from, file));
        from = file;
      }
      await pause(SETTLE_MS);
      sample.pagesVisited = await app.openTabs();
      sample.visited = await memoryNow(app);
    }
  } finally {
    sample.cleanExit = await app.stop();
  }
  for (const file of files) {
    if (sha256(await readFile(file.path)) !== file.hash) throw new Error(`${file.title} changed on disk`);
  }
  const restored = JSON.parse(await readFile(join(userData, "desktop-state.json"), "utf8"));
  const ids = restored.windows.flatMap(window => window.tabs.map(tab => tab.tabId));
  if (ids.join() !== files.map(file => file.tabId).join()) throw new Error("the saved session lost or reordered a tab");
  return sample;
}

async function makeFiles(directory, count, beats) {
  const demo = JSON.parse(await readFile(join(ROOT, "src", "starters", "long-demo.json"), "utf8"));
  const rows = Array.from({ length: beats }, (_, i) => ({ ...demo.rows[i % demo.rows.length], id: `beat-${i}` }));
  return Promise.all(Array.from({ length: count }, async (_, i) => {
    const title = `Restore ${i + 1}`;
    const path = join(directory, `restore-${i + 1}.splitpage`);
    const body = JSON.stringify({ ...demo, title, rows });
    await writeFile(path, body);
    return { tabId: hexId(), title, path, hash: sha256(body) };
  }));
}

function options(argv) {
  const value = (name, fallback) => argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback;
  const builds = argv.flatMap((arg, i) => arg === "--build" ? [argv[i + 1]] : []).map(text => {
    const at = text.indexOf("=");
    return { name: text.slice(0, at), desktop: resolve(text.slice(at + 1)) };
  });
  return {
    builds: builds.length ? builds : [{ name: "current", desktop: join(ROOT, "desktop") }],
    tabs: value("--tabs", "1,5,10").split(",").map(Number),
    rounds: Number(value("--rounds", "3")),
    beats: Number(value("--beats", "30")),
    raw: value("--raw", ""),
    budgetMinutes: Number(value("--budget-minutes", "30"))
  };
}

async function main() {
  if (process.platform !== "win32") throw new Error("This measurement reads Windows process counters and runs only on Windows.");
  const { builds, tabs, rounds, beats, raw, budgetMinutes } = options(process.argv.slice(2));
  const electron = join(ROOT, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const directory = await mkdtemp(join(tmpdir(), "splitpage-restore-cost-"));
  const samples = [];
  process.once("exit", () => { for (const pid of live) killTree(pid); });
  const budget = setTimeout(() => {
    console.error(`stopped: the run passed its ${budgetMinutes} minute budget`);
    process.exit(1);
  }, budgetMinutes * 60_000);
  try {
    for (const count of tabs) {
      const fixtures = join(directory, `files-${count}`);
      await mkdir(fixtures);
      const files = await makeFiles(fixtures, count, beats);
      for (let round = 0; round < rounds; round++) {
        for (const build of round % 2 ? builds.toReversed() : builds) {
          const userData = join(directory, `profile-${count}-${round}-${build.name}`);
          await mkdir(userData);
          for (const profile of PROFILES) {
            const sample = { round, ...await measure({ electron, build, files, userData, profile, full: profile === "used" }) };
            samples.push(sample);
            console.log(JSON.stringify(sample));
          }
          await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        }
      }
    }
  } finally {
    clearTimeout(budget);
    if (raw) await writeFile(resolve(raw), JSON.stringify({ complete: false, builds, samples }, null, 2));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const environment = {
    os: release(), cpu: cpus()[0].model, memoryMiB: Math.round(totalmem() / 1024 / 1024), node: process.version, beats, rounds, settleMs: SETTLE_MS
  };
  const summary = summarize(samples);
  if (raw) await writeFile(resolve(raw), JSON.stringify({ complete: true, environment, builds, samples, summary }, null, 2));
  console.table(summary);
}

if (isMain(import.meta.url)) await main();
