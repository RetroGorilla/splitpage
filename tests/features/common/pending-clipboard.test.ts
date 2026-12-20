import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { writePendingText } from "../../../src/features/common/pending-clipboard.ts";

interface FakeItem { readonly data: Record<string, Promise<Blob>> }

function setItemType(t: TestContext, value: unknown) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  Object.defineProperty(globalThis, "ClipboardItem", { configurable: true, writable: true, value });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "ClipboardItem", saved);
    else Reflect.deleteProperty(globalThis, "ClipboardItem");
  });
}

class Item {
  readonly data: Record<string, Promise<Blob>>;
  constructor(data: Record<string, Promise<Blob>>) { this.data = data; }
}

test("the clipboard write starts before the text is known and receives it later", async t => {
  setItemType(t, Item);
  const items: FakeItem[] = [];
  let resolve: (text: string) => void = () => {};
  const text = new Promise<string>(settle => { resolve = settle; });
  const written: string[] = [];
  const clipboard = {
    async write([item]: FakeItem[]) {
      assert.ok(item);
      items.push(item);
      const blob = await item.data["text/plain"];
      assert.equal(blob?.type, "text/plain");
      written.push(await blob.text());
    },
    async writeText() { assert.fail("the pending write is available"); }
  } as unknown as Clipboard;
  const done = writePendingText(text, clipboard);
  assert.equal(items.length, 1, "the write starts in the same turn as the click");
  assert.deepEqual(written, []);
  resolve("link");
  await done;
  assert.deepEqual(written, ["link"]);
});

test("text that never arrives fails the write, also when the clipboard refuses first", async t => {
  setItemType(t, Item);
  const waits = { async write([item]: FakeItem[]) { await item?.data["text/plain"]; } } as unknown as Clipboard;
  await assert.rejects(writePendingText(Promise.reject(new Error("no link")), waits), /no link/);
  const refuses = { async write() { throw new Error("denied"); } } as unknown as Clipboard;
  await assert.rejects(writePendingText(Promise.reject(new Error("no link")), refuses), /denied/);
});

test("a browser without pending clipboard items writes the text once it is known", async t => {
  setItemType(t, undefined);
  const written: string[] = [];
  const clipboard = { async writeText(value: string) { written.push(value); } } as unknown as Clipboard;
  await writePendingText(Promise.resolve("link"), clipboard);
  assert.deepEqual(written, ["link"]);
});
