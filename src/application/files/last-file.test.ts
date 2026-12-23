import "../../test/_dom.mjs";
import { lastFile as portLastFile } from "../../bootstrap/wiring/ports/files.ts";
import test from "node:test";
import assert from "node:assert/strict";

import { loadLastFileHandle } from "../../adapters/files/last-file.ts";
import type { LastFile } from "./last-file.ts";

function successRequest<T>(result: T): { readonly result: T; onsuccess?: () => void } {
  const request: { readonly result: T; onsuccess?: () => void } = { result };
  queueMicrotask(() => { request.onsuccess?.(); });
  return request;
}

test("the last file port forwards to the legacy loader for stored handles, empty and unavailable storage", async (t) => {
  let stored: unknown;
  const factory = {
    open: () => successRequest({
      close: () => {},
      transaction: () => ({ objectStore: () => ({ get: () => successRequest(stored) }) })
    })
  };
  for (const target of [globalThis, window]) {
    const descriptor = Object.getOwnPropertyDescriptor(target, "indexedDB");
    Object.defineProperty(target, "indexedDB", { configurable: true, value: factory });
    t.after(() => {
      if (descriptor) Object.defineProperty(target, "indexedDB", descriptor);
      else Reflect.deleteProperty(target, "indexedDB");
    });
  }

  const lastFile: LastFile = portLastFile;
  assert.equal(portLastFile, lastFile);
  assert.equal(lastFile.load, loadLastFileHandle);
  assert.equal(await lastFile.load(), null);

  const first = { kind: "file", name: "first.splitpage" };
  stored = first;
  assert.equal(await lastFile.load(), first);

  const second = { kind: "file", name: "second.splitpage" };
  stored = second;
  assert.equal(await lastFile.load(), second);

  t.mock.method(factory, "open", () => { throw new Error("storage unavailable"); });
  assert.equal(await lastFile.load(), null);

  Reflect.deleteProperty(window, "indexedDB");
  assert.equal(await lastFile.load(), null);
});
