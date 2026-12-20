import assert from "node:assert/strict";
import { checkSession, editorTargets, idleCpu, options, parkedState } from "./perf-desktop-tabs.mjs";

const processRow = (pid, cpuMs, started = "638000000000000000") => ({ pid, cpuMs, started });
const before = [processRow(1, 80), processRow(2, 120)];
assert.deepEqual(idleCpu(before, [processRow(2, 145), processRow(1, 85)], 2000),
  { elapsedMs: 2000, cpuMs: 30, corePercent: 1.5 });
assert.equal(idleCpu(before, [processRow(1, 90), processRow(3, 125)], 2000).cpuMs, null);
assert.equal(idleCpu(before, [processRow(1, 90), processRow(2, 125, "638000000000000001")], 2000).cpuMs, null);
assert.equal(idleCpu(before, [processRow(1, 10), processRow(2, 125)], 2000).cpuMs, null);
assert.equal(idleCpu([], [], 2000).cpuMs, null);
assert.equal(idleCpu(before, before, 0).corePercent, null);

assert.deepEqual(editorTargets([
  { id: "loading", type: "page", url: "" },
  { id: "tabstrip", type: "page", url: "splitpage://tabstrip/" },
  { id: "tabstrip-other", type: "page", url: "splitpage://tabstrip/?tab=aa" },
  { id: "window", type: "page", url: "splitpage://app/" },
  { id: "worker", type: "worker", url: "splitpage://app/?tab=aa" },
  { id: "other-origin", type: "page", url: "https://example.test/?tab=aa" },
  { id: "editor", type: "page", url: "splitpage://app/?tab=aa" }
]), { aa: "editor" });
assert.throws(() => editorTargets([
  { id: "first", type: "page", url: "splitpage://app/?tab=aa" },
  { id: "second", type: "page", url: "splitpage://app/?tab=aa" }
]), /same tab/);
assert.equal(parkedState("editor", { freeze: 0, resume: 0 }), "awake");
assert.equal(parkedState("editor", { freeze: 2, resume: 1 }), "frozen");
assert.equal(parkedState("editor", { freeze: 2, resume: 2 }), "awake");
assert.equal(parkedState(undefined, null), "discarded");
assert.throws(() => parkedState("editor", null), /lifecycle counters/);

const files = [{ path: "C:/one.splitpage", tabId: "one" }, { path: "C:/two.splitpage", tabId: "two" }];
const tabs = files.map(file => ({ tabId: file.tabId, source: { absPath: file.path } }));
checkSession([{ activeTabId: "two", tabs }], files, "two");
checkSession([{ activeTabId: "two", tabs: files }], files, "two");
assert.throws(() => checkSession([{ activeTabId: "one", tabs }], files, "two"), /active tab/);
assert.throws(() => checkSession([{ activeTabId: "two", tabs: tabs.toReversed() }], files, "two"), /ordered tab/);
assert.throws(() => checkSession([{ activeTabId: "two", tabs: tabs.slice(1) }], files, "two"), /ordered tab/);
assert.throws(() => checkSession([{ activeTabId: "two", tabs: [...tabs, tabs[1]] }], files, "two"), /ordered tab/);
assert.throws(() => checkSession([{ activeTabId: "two", tabs: [tabs[0], { tabId: "two", path: files[0].path }] }], files, "two"), /source paths/);

const setup = options(["--build", "base=./desktop", "--build", "candidate=../candidate/desktop", "--suspends", "candidate"]);
assert.deepEqual(setup.builds.map(({ name, suspends }) => [name, suspends]), [["base", false], ["candidate", true]]);
assert.throws(() => options(["--build", "invalid"]), /syntax/);
assert.throws(() => options(["--suspends", "invalid"]), /unknown suspension build/);
assert.throws(() => options(["--build", "same=a", "--build", "same=b"]), /unique/);
assert.throws(() => options(["--tabs", "NaN"]), /tabs must be an integer/);
assert.throws(() => options(["--park-ms", "0"]), /park-ms must be an integer/);

console.log("Desktop tab comparison tests passed");
