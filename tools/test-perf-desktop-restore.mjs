import assert from "node:assert/strict";
import { test } from "node:test";
import { privateMemory, processTree, sessionState, summarize } from "./perf-desktop-restore.mjs";

const MIB = 1024 * 1024;
const row = (pid, parent, started, privateBytes = MIB, command = "electron.exe") => ({ pid, parent, started, privateBytes, command });

test("the process tree holds every descendant and leaves out strangers and a reused parent id", () => {
  const rows = [row(10, 1, 100), row(11, 10, 110), row(12, 11, 120), row(20, 1, 100), row(13, 10, 50)];
  assert.deepEqual(processTree(rows, 10).map(item => item.pid), [10, 11, 12]);
  assert.deepEqual(processTree(rows, 99), []);
});

test("private memory adds each process once and counts renderers apart", () => {
  const tree = [row(10, 1, 100, 40 * MIB), row(11, 10, 110, 60 * MIB, "electron.exe --type=renderer --x"), row(12, 10, 110, 20 * MIB, "electron.exe --type=gpu-process")];
  assert.deepEqual(privateMemory(tree), { totalMiB: 120, rendererMiB: 60, processes: 3, renderers: 1 });
});

test("the saved session keeps the files in order and names the active one", () => {
  const files = [{ tabId: "a".repeat(32), path: "C:\\one.splitpage", title: "One" }, { tabId: "b".repeat(32), path: "C:\\two.splitpage", title: "Two" }];
  const state = sessionState(files, 1);
  assert.equal(state.windows[0].activeTabId, files[1].tabId);
  assert.deepEqual(state.windows[0].tabs.map(tab => [tab.tabId, tab.source.absPath, tab.lastKnownTitle]),
    files.map(file => [file.tabId, file.path, file.title]));
});

test("a summary keeps builds, tab counts and profiles apart and leaves unmeasured figures empty", () => {
  const rest = totalMiB => ({ totalMiB, renderers: 2 });
  const rows = summarize([
    { build: "base", tabs: 5, profile: "used", editableMs: 900, rest: rest(500), visited: rest(520), switches: [10, 30], revisits: [5, 7] },
    { build: "base", tabs: 5, profile: "used", editableMs: 1100, rest: rest(600), visited: rest(620), switches: [20, 40], revisits: [6, 8] },
    { build: "base", tabs: 5, profile: "fresh", editableMs: 1500 }
  ]);
  assert.deepEqual(rows[0], { build: "base", tabs: 5, profile: "used", runs: 2, editableMs: 1000, restMiB: 550, visitedMiB: 570,
    renderersAtRest: 2, firstSwitchMs: 15, allSwitchesMs: 25, secondSwitchMs: 6.5 });
  assert.equal(rows[1].editableMs, 1500);
  assert.equal(rows[1].restMiB, null);
});
