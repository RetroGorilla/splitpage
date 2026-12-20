import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { cpus, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import { isMain } from "./main-module.mjs";
import { killTree, launch, privateMemory, processRows, processTree, sessionState, sha256, until } from "./perf-desktop-restore.mjs";
import { latencyFigures } from "./perf-stats.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const entry = fileURLToPath(new URL("./perf-desktop-tabs-entry.cjs", import.meta.url));
const cell = '#rows .cell-editable[data-field="visualText"][contenteditable="true"]';
const readJson = async path => JSON.parse(await readFile(path, "utf8"));
const run = promisify(execFile);

export function editorTargets(targets) {
  const pages = targets.filter(target => target.type === "page" && target.url.startsWith("splitpage://app/")).flatMap(target => {
    const tab = new URL(target.url).searchParams.get("tab");
    return tab ? [[tab, target.id]] : [];
  });
  const byTab = Object.fromEntries(pages);
  assert.equal(Object.keys(byTab).length, pages.length, "multiple editor targets claim the same tab");
  return byTab;
}

export function idleCpu(first, last, elapsedMs) {
  const before = new Map(first.map(row => [row.pid, row]));
  const stable = first.length > 0 && first.length === last.length && last.every(row => {
    const previous = before.get(row.pid);
    return previous?.started === row.started && row.cpuMs >= previous.cpuMs;
  });
  if (!stable || !(elapsedMs > 0)) return { elapsedMs, cpuMs: null, corePercent: null };
  const cpuMs = last.reduce((total, row) => total + row.cpuMs - before.get(row.pid).cpuMs, 0);
  return { elapsedMs, cpuMs, corePercent: 100 * cpuMs / elapsedMs };
}

export function checkSession(windows, files, activeId) {
  assert.equal(windows.length, 1, "expected one restored window");
  assert.equal(windows[0].activeTabId, activeId, "active tab identity");
  assert.deepEqual(windows[0].tabs.map(tab => [tab.tabId, tab.source?.absPath ?? tab.path]),
    files.map(file => [file.tabId, file.path]), "ordered tab identities and source paths");
}

export function options(args) {
  const { values } = parseArgs({ args, options: {
    build: { type: "string", multiple: true }, suspends: { type: "string", multiple: true },
    tabs: { type: "string", default: "5" }, beats: { type: "string", default: "300" },
    rounds: { type: "string", default: "1" }, "settle-ms": { type: "string", default: "7000" },
    "idle-ms": { type: "string", default: "12000" }, "park-ms": { type: "string", default: "45000" },
    "suspend-ms": { type: "string", default: "30000" },
    "budget-minutes": { type: "string", default: "10" }, raw: { type: "string" }
  } });
  for (const [key, min, max] of [["tabs", 3, 20], ["beats", 2, 1000], ["rounds", 1, 20],
    ["settle-ms", 0, 60000], ["idle-ms", 1000, 120000], ["park-ms", 1000, 600000],
    ["suspend-ms", 1000, 600000], ["budget-minutes", 1, 25]]) {
    const number = Number(values[key]);
    assert(Number.isInteger(number) && number >= min && number <= max, `${key} must be an integer in ${min}..${max}`);
    values[key] = number;
  }
  const builds = (values.build ?? ["baseline=desktop"]).map(spec => {
    const match = /^([\w.-]+)=(.+)$/.exec(spec);
    assert(match, "syntax: --build label=path-to-desktop");
    return { name: match[1], desktop: resolve(match[2]), suspends: (values.suspends ?? []).includes(match[1]) };
  });
  const names = new Set(builds.map(build => build.name));
  assert.equal(names.size, builds.length, "build labels must be unique");
  for (const name of values.suspends ?? []) assert(names.has(name), `unknown suspension build ${name}`);
  return { ...values, builds };
}

async function makeFiles(directory, count, beats) {
  const demo = await readJson(join(root, "src", "starters", "long-demo.json"));
  return Promise.all(Array.from({ length: count }, async (_, index) => {
    const identity = `Fixture ${index + 1} first beat`;
    const docId = "d" + randomUUID().replaceAll("-", "");
    const title = `Memory fixture ${index + 1}`;
    const path = join(directory, `${title}.splitpage`);
    const rows = Array.from({ length: beats }, (_, beat) => ({
      ...demo.rows[beat % demo.rows.length], id: `beat-${beat}`, ...(beat === 0 && { visualText: identity })
    }));
    const body = JSON.stringify({ ...demo, title, docId, rows });
    await writeFile(path, body);
    return { tabId: randomUUID().replaceAll("-", ""), title, docId, path, identity, beats, hash: sha256(body) };
  }));
}

const shell = (page, op, args = {}) => page.evaluate(
  `window.splitpageDesktop.__testShell(${JSON.stringify(op)}, ${JSON.stringify(args)})`);

const observeLifecycle = page => page.evaluate(`(() => {
  if (window.__tabsBenchmarkLifecycle) return;
  const counts = window.__tabsBenchmarkLifecycle = { freeze: 0, resume: 0 };
  document.addEventListener("freeze", () => counts.freeze++);
  document.addEventListener("resume", () => counts.resume++);
})()`);

const lifecycle = page => page.evaluate("window.__tabsBenchmarkLifecycle");

export function parkedState(target, counts) {
  if (!target) return "discarded";
  assert(counts && counts.freeze >= counts.resume, "invalid editor lifecycle counters");
  return counts.freeze > counts.resume ? "frozen" : "awake";
}

async function parkedEditors(app, files) {
  const targets = editorTargets(await app.targets());
  const parked = new Map();
  for (const file of files) {
    const target = targets[file.tabId];
    const counts = target ? await lifecycle(await app.page(file.tabId)) : null;
    parked.set(file, { state: parkedState(target, counts), counts });
  }
  return parked;
}

async function ready(app, file, resume = 0) {
  const page = await app.page(file.tabId);
  let observed;
  try {
    await until(async () => {
      observed = await page.evaluate(`(() => {
        const formats = window.__splitpageFormats;
        const state = formats?.state();
        const cell = document.querySelector(${JSON.stringify(cell)});
        return { title: state?.title, docId: formats?.docId(), beats: state?.rows.length,
          firstBeat: state?.rows[0]?.visualText?.includes(${JSON.stringify(file.identity)}),
          editable: !!cell?.getBoundingClientRect().height && !!window.__desktopTest,
          resumes: window.__tabsBenchmarkLifecycle?.resume ?? 0,
          visibility: document.visibilityState };
      })()`);
      return observed.title === file.title && observed.docId === file.docId && observed.beats === file.beats &&
        observed.firstBeat && observed.editable && observed.visibility === "visible" && observed.resumes >= resume;
    }, `${file.title} to be visible and editable`);
  } catch (error) {
    throw new Error(`${error.message}; observed ${JSON.stringify(observed)}`, { cause: error });
  }
  return page;
}

async function visit(app, from, file, resume) {
  const previous = await app.page(from.tabId);
  const before = editorTargets(await app.targets())[file.tabId];
  const began = performance.now();
  await shell(previous, "activateTab", { tabId: file.tabId });
  const page = await ready(app, file, resume);
  const readyMs = performance.now() - began;
  const after = editorTargets(await app.targets())[file.tabId];
  assert(after, "active editor target missing");
  return { page, began, readyMs, retained: before === after };
}

async function putText(page, marker) {
  assert(await page.evaluate(`(() => {
    const el = document.querySelectorAll(${JSON.stringify(cell)})[1];
    el?.focus();
    if (!el || document.activeElement !== el) return false;
    getSelection().selectAllChildren(el);
    return true;
  })()`), "could not focus the script cell");
  await page.send("Input.insertText", { text: marker });
  await page.evaluate("document.activeElement.blur()");
  await until(() => hasText(page, marker), "edit to enter document state");
}

const hasText = (page, marker) => page.evaluate(
  `window.__splitpageFormats.state().rows.some(row => row.visualText.includes(${JSON.stringify(marker)}))`);

async function snapshot(app) {
  const began = performance.now();
  const rows = processTree(await processRows(), app.child.pid);
  assert(rows.length, "Electron process tree vanished");
  return { at: (began + performance.now()) / 2, rows };
}

async function phase(app, file, visibilityPath, config, signal) {
  const page = await ready(app, file);
  const native = await readJson(visibilityPath);
  assert.deepEqual(native, { shown: true, minimized: false });
  const visibility = await page.evaluate("document.visibilityState");
  assert.equal(visibility, "visible");
  const before = editorTargets(await app.targets());
  const first = await snapshot(app);
  await delay(config["idle-ms"], undefined, { signal });
  const last = await snapshot(app);
  const after = editorTargets(await app.targets());
  assert(before[file.tabId] && after[file.tabId], "active editor target missing from idle sample");
  assert.equal(await page.evaluate("document.visibilityState"), "visible");
  assert.deepEqual(await readJson(visibilityPath), native);
  return {
    native, visibility, before, after, loadedEditors: Object.keys(after).length,
    initialMemory: privateMemory(first.rows), memory: privateMemory(last.rows),
    cpu: idleCpu(first.rows, last.rows, last.at - first.at)
  };
}

async function unchanged(files) {
  for (const file of files) assert.equal(sha256(await readFile(file.path)), file.hash, `${file.title} changed on disk`);
}

async function measure(build, directory, config, sample, live, signal) {
  const profile = join(directory, "profile");
  const launcher = join(directory, "launcher");
  const visibilityPath = join(directory, "visibility.json");
  await Promise.all([mkdir(profile), mkdir(launcher)]);
  const { name, productName, version } = await readJson(join(build.desktop, "package.json"));
  await Promise.all([
    symlink(build.desktop, join(directory, "desktop"), "junction"),
    copyFile(entry, join(launcher, "entry.cjs")),
    writeFile(join(launcher, "package.json"), JSON.stringify({ name, productName, version, main: "entry.cjs" }))
  ]);
  const files = await makeFiles(directory, config.tabs, config.beats);
  const home = files.at(-1);
  const first = files[0];
  const statePath = join(profile, "desktop-state.json");
  await writeFile(statePath, JSON.stringify(sessionState(files, files.length - 1)));
  const electron = join(root, "desktop", "node_modules", "electron", "dist", "electron.exe");
  const start = async () => {
    signal.throwIfAborted();
    const app = await launch(electron, build.desktop, profile, {
      entry: launcher, refreshPages: true, stderr: "inherit", args: ["--disable-features=CalculateNativeWinOcclusion"],
      env: {
        SPLITPAGE_BENCH_DESKTOP: build.desktop, SPLITPAGE_BENCH_VISIBILITY: visibilityPath,
        SPLITPAGE_TEST_TAB_SUSPEND_MS: build.suspends ? String(config["suspend-ms"]) : "0"
      }
    });
    live.add(app.child.pid);
    app.child.once("exit", () => live.delete(app.child.pid));
    return app;
  };
  let app;
  try {
    app = await start();
    await observeLifecycle(await ready(app, home));
    await delay(config["settle-ms"], undefined, { signal });
    sample.restored = await phase(app, home, visibilityPath, config, signal);
    assert.equal(sample.restored.loadedEditors, 1, "one editor should load on restore");
    assert.deepEqual(sample.restored.before, sample.restored.after, "restored editor changed during the sample");

    let active = home;
    for (const file of files) {
      await observeLifecycle((await visit(app, active, file)).page);
      active = file;
    }
    const repeat = [];
    for (const file of [...files, ...files]) {
      const result = await visit(app, active, file);
      assert(result.retained, "a repeat switch lost its loaded editor");
      repeat.push(result.readyMs);
      active = file;
    }
    sample.repeatSwitchMs = latencyFigures(repeat);
    await delay(config["settle-ms"], undefined, { signal });
    sample.loaded = await phase(app, home, visibilityPath, config, signal);
    assert.equal(Object.keys(sample.loaded.before).length, files.length, "all editors must be loaded at the first snapshot");
    assert.deepEqual(sample.loaded.before, sample.loaded.after, "loaded population changed during the sample");
    for (const file of files) {
      assert.deepEqual(await lifecycle(await app.page(file.tabId)), { freeze: 0, resume: 0 },
        "an editor froze before the loaded measurement ended");
    }

    await delay(config["park-ms"], undefined, { signal });
    const parkedBefore = await parkedEditors(app, files);
    sample.parked = await phase(app, home, visibilityPath, config, signal);
    assert.deepEqual(sample.parked.before, sample.parked.after, "parked population changed during the sample");
    assert.equal(sample.parked.after[home.tabId], sample.loaded.before[home.tabId], "active editor was replaced while idle");
    const parked = await parkedEditors(app, files);
    assert.deepEqual(parked, parkedBefore, "editor lifecycle changed during the parked sample");
    sample.parked.editors = files.map(file => ({ tabId: file.tabId, ...parked.get(file) }));
    assert.equal(parked.get(home).state, "awake", "active editor suspended");
    const suspended = files.filter(file => parked.get(file).state !== "awake");
    if (build.suspends) assert(suspended.length > 0, "no inactive editor suspended");
    else assert.equal(suspended.length, 0, "loaded-only build suspended an editor");
    await unchanged(files);

    const destinations = [...suspended];
    if (!build.suspends) destinations.push(first);
    sample.afterParkEdits = [];
    const saved = destinations[0];
    const saveMarker = "BENCHMARK-SAVED-TEXT";
    for (const [index, file] of destinations.entries()) {
      const { state, counts } = parked.get(file);
      const result = await visit(app, home, file, state === "frozen" ? counts.freeze : 0);
      assert.equal(result.retained, state !== "discarded", "wake changed the editor target unexpectedly");
      const marker = index === 0 ? saveMarker : `BENCHMARK-WAKE-${index}`;
      await putText(result.page, marker);
      sample.afterParkEdits.push({ state, readyMs: result.readyMs, committedMs: performance.now() - result.began });
      await result.page.evaluate("window.__desktopTest.runMenuCommand('save')");
      const disk = await until(async () => {
        const current = await readJson(file.path);
        return current.rows?.some(row => row.visualText.includes(marker)) ? current : null;
      }, "saved marker on disk");
      assert.equal(disk.docId, file.docId, "save changed document identity");
      assert(disk.rows[0].visualText.includes(file.identity), "save changed the fixture's identity row");
      await until(async () => {
        const { windows } = await shell(result.page, "listTargets");
        return windows[0]?.tabs.find(tab => tab.tabId === file.tabId)?.dirty === false;
      }, "saved tab to become clean");
      file.hash = sha256(await readFile(file.path));
      await visit(app, file, home);
    }
    const homePage = await app.page(home.tabId);
    checkSession((await shell(homePage, "listTargets")).windows, files, home.tabId);
    assert(await app.stop(() => homePage.evaluate("window.splitpageDesktop.__testRequestQuit()")),
      "clean quit fell back to killing Electron");
    assert.equal(app.child.exitCode, 0, "Electron did not exit successfully on clean quit");
    app = null;
    const persisted = (await readJson(statePath)).windows;
    const persistedActive = files.find(file => file.tabId === persisted[0]?.activeTabId);
    assert(persistedActive, "clean quit left no restorable active tab");
    checkSession(persisted, files, persistedActive.tabId);
    sample.quit = { keptActive: persistedActive === home };
    await unchanged(files);
    app = await start();
    const restoredPage = await ready(app, persistedActive);
    checkSession((await shell(restoredPage, "listTargets")).windows, files, persistedActive.tabId);
    const reopened = persistedActive === saved ? restoredPage : (await visit(app, persistedActive, saved)).page;
    assert(await hasText(reopened, saveMarker), "saved edit missing after clean relaunch");
    await observeLifecycle(reopened);

    const autosave = await reopened.evaluate("localStorage.getItem('splitpage-autosave') !== '0'");
    if (autosave) await reopened.evaluate("window.__desktopTest.runMenuCommand('autosave')");
    assert.equal(await reopened.evaluate("localStorage.getItem('splitpage-autosave')"), "0");
    const marker = "BENCHMARK-RECOVERY-TEXT";
    await putText(reopened, marker);
    assert((await reopened.evaluate("window.__desktopTest.drafts.flushNow()"))?.ok, "draft flush failed");
    await visit(app, saved, home);
    await delay(config["park-ms"], undefined, { signal });
    assert(editorTargets(await app.targets())[saved.tabId], "inactive dirty editor was discarded");
    assert.deepEqual(await lifecycle(await app.page(saved.tabId)), { freeze: 0, resume: 0 }, "inactive dirty editor froze");
    assert((await (await app.page(home.tabId)).evaluate(
      `window.splitpageDesktop.__testDraftStatus(${JSON.stringify(saved.tabId)})`)).hasDraft, "inactive dirty tab lost its durable draft");
    await unchanged(files);
    const beforeCrash = (await readJson(statePath)).windows;
    const restoredActive = files.find(file => file.tabId === beforeCrash[0]?.activeTabId);
    assert(restoredActive, "session has no restorable active tab");
    checkSession(beforeCrash, files, restoredActive.tabId);
    assert(await app.crash(), "Electron did not exit after the simulated crash");
    app = null;
    app = await start();
    const activePage = await ready(app, restoredActive);
    const recoveryPage = restoredActive === saved ? activePage : (await visit(app, restoredActive, saved)).page;
    await until(() => hasText(recoveryPage, marker), "dirty edit to recover");
    const listing = (await shell(recoveryPage, "listTargets")).windows;
    checkSession(listing, files, saved.tabId);
    assert.deepEqual(listing[0].tabs.filter(tab => tab.dirty).map(tab => tab.tabId), [saved.tabId],
      "recovery must leave exactly one dirty tab");
    await unchanged(files);
    assert(await app.crash(), "could not shut down the disposable recovered session");
    app = null;
    sample.safety = "passed";
  } finally {
    if (app) await app.stop();
  }
}

async function main() {
  assert.equal(process.platform, "win32", "requires Windows process counters");
  const config = options(process.argv.slice(2));
  for (const build of config.builds) {
    const { stdout } = await run("git", ["-C", build.desktop, "rev-parse", "HEAD"], { timeout: 5000, windowsHide: true });
    build.commit = stdout.trim();
    build.pageSha256 = sha256(await readFile(join(dirname(build.desktop), "index.html")));
  }
  const electron = await readJson(join(root, "desktop", "node_modules", "electron", "package.json"));
  const directory = await mkdtemp(join(tmpdir(), "splitpage-tabs-bench-"));
  const live = new Set();
  const abort = new AbortController();
  const stop = () => {
    abort.abort(new Error("benchmark budget expired or run interrupted"));
    for (const pid of live) killTree(pid);
  };
  const budget = setTimeout(stop, config["budget-minutes"] * 60_000);
  process.once("SIGINT", stop);
  const output = { complete: false, environment: { windows: release(), cpu: cpus()[0].model, logicalCpus: cpus().length,
    node: process.version, electron: electron.version }, config, samples: [] };
  try {
    for (let round = 0; round < config.rounds; round++) {
      for (const [index, build] of (round % 2 ? config.builds.toReversed() : config.builds).entries()) {
        abort.signal.throwIfAborted();
        const fixture = join(directory, `run-${round}-${index}`);
        await mkdir(fixture);
        const sample = { round, build: build.name };
        output.samples.push(sample);
        try {
          await measure(build, fixture, config, sample, live, abort.signal);
        } catch (error) {
          sample.error = error.message;
          throw error;
        } finally {
          console.log(JSON.stringify(sample));
        }
      }
    }
    output.complete = true;
  } finally {
    clearTimeout(budget);
    process.removeListener("SIGINT", stop);
    for (const pid of live) killTree(pid);
    try { if (config.raw) await writeFile(resolve(config.raw), JSON.stringify(output, null, 2)); }
    finally { await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
  }
}

if (isMain(import.meta.url)) await main();
