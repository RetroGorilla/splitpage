import assert from "node:assert/strict";
import { test } from "node:test";
import { sharedScriptKey } from "../../shared/shared-script.ts";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const { createRecents } = require(path.join(here, "..", "recents.ts"));
const { createFileRegistry } = require(path.join(here, "..", "file-service.ts"));
const { LAST_KNOWN_TITLE_MAX, RECENTS_MAX } = require(path.join(here, "..", "desktop-state.ts"));

const pathKey = (p) => p.toLowerCase();

function harness(saved, sharedScripts, shared) {
  const writes = [];
  let state = { recents: saved || [], sharedScripts };
  const store = {
    read: () => structuredClone(state),
    write: (mutator) => {
      const next = mutator(structuredClone(state));
      state = next;
      writes.push(structuredClone(next.recents));
      return Promise.resolve(true);
    }
  };
  const fileIds = createFileRegistry();
  const recents = createRecents({ store, pathKey, fileIds, shared: shared && sharedScriptKey });
  return { recents, writes, fileIds, state: () => state };
}

test("shared Recent is ordered with files and can be hidden without removing its catalogue entry", async () => {
  const entry = { deployment: "relay", script: "script", title: "Shared production", relayUrl: "wss://relay.example/", at: 10 };
  const files = [{ absPath: "/docs/One.splitpage", title: "One", at: 5 }];
  const enabled = harness(files, [entry], true);
  const release = harness(files, [entry], false);
  enabled.recents.load();
  release.recents.load();
  const [shared, file] = enabled.recents.forRenderer();
  assert.deepEqual(shared, { fileId: "shared:relay/script", shared: true, name: entry.title, title: entry.title, at: 10 });
  assert.equal(file.title, "One");
  assert.deepEqual(enabled.recents.findSharedRecent(shared.fileId), entry);
  assert.equal(release.recents.forRenderer().length, 1);
  assert.equal(release.recents.findSharedRecent(shared.fileId), undefined);
  await enabled.recents.hideSharedRecents(shared.fileId);
  assert.equal(enabled.recents.forRenderer().length, 1);
  assert.deepEqual(enabled.state().sharedScripts, [{ ...entry, recent: false }]);
  assert.deepEqual(enabled.recents.sharedOnComputer(), [entry], "a forgotten script is still on this computer");
  assert.equal(enabled.recents.findSharedRecent(shared.fileId).script, "script", "and can still be opened");
  assert.equal(release.recents.sharedOnComputer, undefined);
  await enabled.recents.forgetShared("relay/other");
  assert.equal(enabled.state().sharedScripts.length, 1);
  assert.equal(await enabled.recents.forgetShared("relay/script"), true);
  assert.deepEqual(enabled.recents.sharedOnComputer(), [], "a removed script is no longer on this computer");
});

test("recents load from the store and are described for the renderer by file id, name and title", () => {
  const h = harness([{ absPath: "/docs/One.splitpage", title: "One", at: 5 }]);
  h.recents.load();
  const [row] = h.recents.forRenderer();
  assert.deepEqual({ ...row, fileId: undefined }, { fileId: undefined, name: "One.splitpage", title: "One", at: 5 });
  assert.equal(h.fileIds.pathOf(row.fileId), "/docs/One.splitpage");
  assert.equal(h.recents.forRenderer()[0].fileId, row.fileId);
});

test("noting a new file puts it first and reports a change", () => {
  const h = harness([{ absPath: "/a", title: "A", at: 1 }]);
  h.recents.load();
  assert.equal(h.recents.note("/b", "B"), true);
  assert.deepEqual(h.recents.list().map((r) => r.absPath), ["/b", "/a"]);
});

test("noting the first file again changes only its time unless its title changed", () => {
  const h = harness([{ absPath: "/a", title: "A", at: 1 }]);
  h.recents.load();
  assert.equal(h.recents.note("/A", "A"), false);
  assert.ok(h.recents.list()[0].at > 1);
  assert.equal(h.recents.note("/a", ""), false);
  assert.equal(h.recents.note("/a", "Renamed"), true);
  assert.equal(h.recents.list()[0].title, "Renamed");
});

test("noting a later file moves it first and keeps its old title when given none", () => {
  const h = harness([{ absPath: "/a", title: "A", at: 1 }, { absPath: "/b", title: "B", at: 2 }]);
  h.recents.load();
  assert.equal(h.recents.note("/B", ""), true);
  assert.deepEqual(h.recents.list().map((r) => [r.absPath, r.title]), [["/B", "B"], ["/a", "A"]]);
});

test("noting ignores a missing path, trims long titles and keeps at most the limit", () => {
  const h = harness();
  h.recents.load();
  assert.equal(h.recents.note("", "x"), false);
  assert.equal(h.recents.note(null, "x"), false);
  h.recents.note("/long", "t".repeat(LAST_KNOWN_TITLE_MAX + 10));
  assert.equal(h.recents.list()[0].title.length, LAST_KNOWN_TITLE_MAX);
  for (let i = 0; i < RECENTS_MAX + 5; i++) h.recents.note("/f" + i, "");
  assert.equal(h.recents.list().length, RECENTS_MAX);
  assert.equal(h.recents.list()[0].absPath, "/f" + (RECENTS_MAX + 4));
});

test("a recent is removed by its file id, and an unknown id removes nothing", () => {
  const h = harness([{ absPath: "/a", title: "A", at: 1 }, { absPath: "/b", title: "B", at: 2 }]);
  h.recents.load();
  const [, b] = h.recents.forRenderer();
  assert.equal(h.recents.removeByFileId("nope"), false);
  assert.equal(h.recents.removeByFileId(42), false);
  assert.equal(h.recents.removeByFileId(b.fileId), true);
  assert.deepEqual(h.recents.list().map((r) => r.absPath), ["/a"]);
});

test("clearing reports whether there was anything to clear", () => {
  const h = harness([{ absPath: "/a", title: "A", at: 1 }]);
  h.recents.load();
  assert.equal(h.recents.clear(), true);
  assert.deepEqual(h.recents.list(), []);
  assert.equal(h.recents.clear(), false);
});

test("persisting writes a copy of the list into the stored state", async () => {
  const h = harness();
  h.recents.load();
  h.recents.note("/a", "A");
  assert.equal(await h.recents.persist(), true);
  h.recents.list()[0].title = "changed after";
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0][0].title, "A");
  assert.equal(h.state().recents[0].absPath, "/a");
});

test("the saved folder is independent of recents and survives reloading and clearing them", async () => {
  const h = harness();
  h.recents.load();
  const saved = path.resolve("saved scripts", "video.md");
  assert.equal(await h.recents.noteSaved(saved), true);
  h.recents.note(path.resolve("opened", "other.splitpage"), "Other");
  await h.recents.persist();
  h.recents.load();
  assert.equal(h.recents.lastSavedFolder(), path.dirname(saved));
  assert.equal(h.recents.clear(), true);
  await h.recents.persist();
  assert.equal(h.recents.lastSavedFolder(), path.dirname(saved));
});

test("noting a saved folder refuses missing and relative paths", async () => {
  const h = harness();
  for (const candidate of [undefined, null, 42, "", "relative.splitpage"]) {
    assert.equal(await h.recents.noteSaved(candidate), false);
  }
  assert.equal(h.recents.lastSavedFolder(), undefined);
  assert.equal(h.writes.length, 0);
});
