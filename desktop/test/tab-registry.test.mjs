import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedScriptKey } from "../../shared/shared-script.ts";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createTabRegistry } = require(path.join(here, "..", "tab-registry.ts"));
const { TAB_OR_WINDOW_ID_RE } = require(path.join(here, "..", "desktop-state.ts"));

const pathKey = (p) => p.toLowerCase();
const ID_A = "a".repeat(32);
const ID_B = "b".repeat(32);
const fileTab = (id, absPath) => ({ id, source: { kind: "file", absPath } });

test("a preferred tab id is kept when it is well formed and free", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  assert.equal(r.mintUniqueTabId(ID_A), ID_A);
  r.tabs.set(ID_A, {});
  const minted = r.mintUniqueTabId(ID_A);
  assert.notEqual(minted, ID_A);
  assert.match(minted, TAB_OR_WINDOW_ID_RE);
  assert.match(r.mintUniqueTabId("not an id"), TAB_OR_WINDOW_ID_RE);
  assert.match(r.mintUniqueTabId(undefined), TAB_OR_WINDOW_ID_RE);
});

test("window ids are checked against windows, not tabs", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  r.tabs.set(ID_A, {});
  assert.equal(r.mintUniqueWindowId(ID_A), ID_A);
  r.windowsById.set(ID_B, {});
  assert.notEqual(r.mintUniqueWindowId(ID_B), ID_B);
  assert.equal(r.mintUniqueTabId(ID_B), ID_B);
});

test("the first window record is the first one added, or none", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  assert.equal(r.firstWindowRecord(), null);
  const one = { id: "1" }, two = { id: "2" };
  r.windowsById.set("1", one);
  r.windowsById.set("2", two);
  assert.equal(r.firstWindowRecord(), one);
  r.windowsById.delete("1");
  assert.equal(r.firstWindowRecord(), two);
});

test("a routing key stays with a live owner and passes on once the owner is gone", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  const map = new Map();
  r.tabs.set(ID_A, {});
  assert.equal(r.claimRoutingKey(map, "k", ID_A), true);
  assert.equal(r.claimRoutingKey(map, "k", ID_A), true);
  assert.equal(r.claimRoutingKey(map, "k", ID_B), false);
  assert.equal(map.get("k"), ID_A);
  r.tabs.delete(ID_A);
  assert.equal(r.claimRoutingKey(map, "k", ID_B), true);
  assert.equal(map.get("k"), ID_B);
});

test("a file tab is indexed by its path key, and a blank tab is not", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  const a = fileTab(ID_A, "/Docs/One.splitpage");
  r.tabs.set(ID_A, a);
  r.indexTabSource(a);
  r.indexTabSource({ id: ID_B, source: { kind: "blank" } });
  assert.deepEqual([...r.pathToTabId], [["/docs/one.splitpage", ID_A]]);
});

test("a shared identity routes to its live tab and is scoped by deployment", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  const a = { id: ID_A, source: { kind: "shared", deployment: "one", script: "production" } };
  const b = { id: ID_B, source: { ...a.source, deployment: "two" } };
  r.tabs.set(a.id, a);
  r.tabs.set(b.id, b);
  r.indexTabSource(a);
  r.indexTabSource({ ...b, source: a.source });
  r.indexTabSource(b);
  assert.equal(r.sharedTab("one/production"), a);
  assert.equal(r.sharedTab("two/production"), b);
  assert.equal(r.pathToTabId.size, 0);
  r.unindexTabSource(a);
  assert.equal(r.sharedTab("one/production"), undefined);
});

test("every source a tab takes, file or blank, is reported once as it is indexed", () => {
  const seen = [];
  const r = createTabRegistry({ sharedScriptKey, pathKey, sourceChanged: (tab) => seen.push([tab.id, tab.source.kind === "file" ? tab.source.absPath : null]) });
  r.indexTabSource(fileTab(ID_A, "/one"));
  r.indexTabSource({ id: ID_A, source: { kind: "blank" } });
  r.unindexTabSource({ id: ID_A });
  assert.deepEqual(seen, [[ID_A, "/one"], [ID_A, null]]);
});

test("a second live tab on the same path does not take the path over", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  const a = fileTab(ID_A, "/one"), b = fileTab(ID_B, "/ONE");
  r.tabs.set(ID_A, a); r.tabs.set(ID_B, b);
  r.indexTabSource(a);
  r.indexTabSource(b);
  assert.equal(r.pathToTabId.get("/one"), ID_A);
});

test("a file is found by any path that reaches it, the path as written first, and never as another tab's own file", () => {
  const real = new Map([["/link", "/one"], ["/other-link", "/one"]]);
  const fileKeys = { known: (p) => { const key = pathKey(p); return real.has(key) ? [key, real.get(key)] : [key]; } };
  const r = createTabRegistry({ sharedScriptKey, pathKey, fileKeys });
  const a = fileTab(ID_A, "/link"), b = fileTab(ID_B, "/one");
  r.tabs.set(ID_A, a);
  r.indexTabSource(a);
  for (const p of ["/link", "/one", "/ONE", "/other-link"]) assert.equal(r.tabOnFile(p), a, p);
  assert.equal(r.tabOnFile("/two"), undefined);
  assert.equal(r.tabOnFile("/one", ID_A), undefined, "a tab is not refused its own file");
  r.tabs.set(ID_B, b);
  r.indexTabSource(b);
  assert.equal(r.tabOnFile("/one"), b, "a restored session can hold both paths; each opens its own tab");
  assert.equal(r.tabOnFile("/one", ID_B), a);
  real.delete("/link");
  assert.equal(r.tabOnFile("/one", ID_B), undefined, "a path that no longer leads to the file is another file");
  r.tabs.delete(ID_B);
  assert.equal(r.tabOnFile("/one"), undefined, "a tab that is gone holds nothing");
});

test("a departure counts as stored only once a state write took it, and only for the script that was left", async () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  const left = { deployment: "d", script: "left" }, other = sharedScriptKey({ deployment: "d", script: "other" });
  const tab = { id: ID_A, source: { kind: "shared", ...left }, sharedAttached: true };
  let writes = 0, taken = false;
  const persist = async () => { writes++; return taken; };
  const leave = () => r.leaveShared(tab, { kind: "blank" }, persist);
  const stored = key => r.departureStored(tab, key, leave, persist);
  r.tabs.set(ID_A, tab);
  r.indexTabSource(tab);
  assert.equal(await stored(other), true);
  assert.equal(writes, 0, "a script the tab never held needs no write");
  const running = Promise.withResolvers();
  const leaving = r.leaveShared(tab, { kind: "blank" }, () => running.promise);
  assert.deepEqual([tab.source, tab.sharedAttached, r.sharedTab(sharedScriptKey(left))], [{ kind: "blank" }, false, undefined]);
  assert.equal(await stored(sharedScriptKey(left)), false, "a write still running is not a stored departure");
  running.resolve(false);
  assert.equal(await leaving, false);
  assert.equal(await stored(sharedScriptKey(left)), false);
  assert.equal(await stored(other), true);
  taken = true;
  assert.equal(await stored(sharedScriptKey(left)), true);
  taken = false;
  assert.equal(await stored(sharedScriptKey(left)), true, "a stored departure is not asked for again");
});

test("unindexing drops every path the tab holds and leaves others", () => {
  const r = createTabRegistry({ sharedScriptKey, pathKey });
  r.pathToTabId.set("/one", ID_A);
  r.pathToTabId.set("/draft-of-one", ID_A);
  r.pathToTabId.set("/two", ID_B);
  r.unindexTabSource({ id: ID_A });
  assert.deepEqual([...r.pathToTabId], [["/two", ID_B]]);
});
