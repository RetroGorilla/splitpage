import "../../../src/test/_dom.mjs";
import { lastFile as portLastFile } from "../../../src/bootstrap/wiring/ports/files.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory as FakeIDBFactory } from "fake-indexeddb";
import type { LastFile } from "../../../src/application/files/last-file.ts";

import { forgetLastFileHandle, loadLastFileHandle, rememberLastFileHandle } from "../../../src/adapters/files/last-file.ts";

function handleStore() {
  const stored = new Map<string, unknown>();
  const done = (target: object) => {
    const settled = target as { onsuccess?: () => void; oncomplete?: () => void };
    setTimeout(() => { settled.onsuccess?.(); settled.oncomplete?.(); }, 0);
  };
  const db = { close: () => {}, transaction: () => {
    const tx: { oncomplete?: () => void; onerror?: () => void; objectStore: () => unknown } = { objectStore: () => ({
      get: (key: string) => { const req = { result: stored.get(key) }; done(req); done(tx); return req; },
      put: (value: unknown, key: string) => { stored.set(key, value); done(tx); },
      delete: (key: string) => { stored.delete(key); done(tx); }
    }) };
    return tx;
  } };
  const factory = { open: () => { const req = { result: db }; done(req); return req; } };
  return { stored, factory };
}

function entry(path: string) {
  return { kind: "file" as const, name: path.slice(path.lastIndexOf("/") + 1), path, isSameEntry: async (other: { path?: string }) => other.path === path };
}

for (const scenario of ["the same file", "a newer file", "nothing"] as const) {
  test("forgetting a vanished last file when the store holds " + scenario, async () => {
    const { stored, factory } = handleStore();
    const previous = Object.getOwnPropertyDescriptor(window, "indexedDB");
    const previousGlobal = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    Object.defineProperty(window, "indexedDB", { configurable: true, value: factory });
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
    try {
      const gone = entry("/scripts/Pilot.splitpage");
      if (scenario !== "nothing") stored.set("last", scenario === "the same file" ? entry("/scripts/Pilot.splitpage") : entry("/scripts/Episode 2.splitpage"));
      await forgetLastFileHandle(gone);
      const left = await loadLastFileHandle() as { path?: string } | null;
      assert.equal(left?.path ?? null, scenario === "a newer file" ? "/scripts/Episode 2.splitpage" : null);
    } finally {
      if (previous) Object.defineProperty(window, "indexedDB", previous);
      else Reflect.deleteProperty(window, "indexedDB");
      if (previousGlobal) Object.defineProperty(globalThis, "indexedDB", previousGlobal);
      else Reflect.deleteProperty(globalThis, "indexedDB");
    }
  });
}

test("last file reads the handle stored by the legacy prelude at call time", async () => {
  const last: LastFile = portLastFile;
  const factory = new FakeIDBFactory();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const previousWindow = Object.getOwnPropertyDescriptor(window, "indexedDB");
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: factory });
  Object.defineProperty(window, "indexedDB", { configurable: true, value: factory });
  try {
    assert.equal(await last.load(), null);
    await rememberLastFileHandle({ kind: "file", name: "first.splitpage" });
    assert.deepEqual(await last.load(), { kind: "file", name: "first.splitpage" });
    const first = { ...window.sessionStorage };
    window.sessionStorage.clear();
    await rememberLastFileHandle({ kind: "file", name: "second.splitpage" });
    assert.deepEqual(await last.load(), { kind: "file", name: "second.splitpage" });
    window.sessionStorage.clear();
    assert.deepEqual(await last.load(), { kind: "file", name: "second.splitpage" }, "a fresh tab uses the last project");
    Object.assign(window.sessionStorage, first);
    assert.deepEqual(await last.load(), { kind: "file", name: "first.splitpage" }, "a reload resumes this tab's project");
  } finally {
    window.sessionStorage.clear();
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    if (previousWindow) Object.defineProperty(window, "indexedDB", previousWindow);
    else Reflect.deleteProperty(window, "indexedDB");
  }
});
