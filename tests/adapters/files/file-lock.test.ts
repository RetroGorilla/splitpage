import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { fileLockName, lockFile } from "../../../src/adapters/files/file-lock.ts";
import type { FileLocks } from "../../../src/adapters/files/file-lock.ts";
import { checkFileConflict, writeToHandle } from "../../../src/adapters/files/file-target.ts";
import type { FileHandle } from "../../../src/adapters/files/file-target.ts";

let files = 0;
const freshName = (): string => "script-" + (++files) + ".md";

async function turns(count = 20): Promise<void> {
  for (let turn = 0; turn < count; turn++) await new Promise((resolve) => { setImmediate(resolve); });
}

interface Disk {
  text: string;
  lastModified: number;
  permission: "granted" | "prompt";
  closeWaits: Promise<void> | null;
  readonly log: string[];
}

function newDisk(): Disk {
  return { text: "old", lastModified: 1, permission: "granted", closeWaits: null, log: [] };
}

function tabHandle(disk: Disk, name: string, answerPrompt?: Promise<void>): FileHandle {
  return {
    name,
    createWritable: async () => {
      if (disk.permission === "prompt") await answerPrompt;
      let body = "";
      return {
        write: async (given) => { body = String(given); },
        close: async () => {
          await disk.closeWaits;
          await turns(3);
          disk.text = body;
          disk.lastModified++;
          disk.log.push(body);
        },
        abort: async () => { disk.log.push("aborted " + body); }
      };
    },
    getFile: async () => {
      await turns(3);
      return { lastModified: disk.lastModified };
    }
  };
}

function save(disk: Disk, name: string, body: string, answerPrompt?: Promise<void>): ReturnType<typeof writeToHandle> {
  const handle = tabHandle(disk, name, answerPrompt);
  return writeToHandle(handle, body, undefined, undefined, undefined, async () => (await checkFileConflict(handle, 1)).ok);
}

test("of two tabs saving one file at the same instant, the second sees the first and writes nothing", async () => {
  const disk = newDisk(), name = freshName();
  assert.deepEqual(await Promise.all([save(disk, name, "from A"), save(disk, name, "from B")]), [{ lastModified: 2 }, null]);
  assert.deepEqual([disk.text, disk.log], ["from A", ["from A", "aborted from B"]]);
});

test("a write takes its own stamp, also when another tab waits to write the same file", async () => {
  const disk = newDisk(), name = freshName();
  const forced = [writeToHandle(tabHandle(disk, name), "one"), writeToHandle(tabHandle(disk, name), "two")];
  assert.deepEqual(await Promise.all(forced), [{ lastModified: 2 }, { lastModified: 3 }]);
});

test("a permission prompt left open in one tab does not hold up a save in another", async () => {
  const disk = newDisk(), name = freshName();
  let allow = (): void => {};
  disk.permission = "prompt";
  const asking = save(disk, name, "asked", new Promise((resolve) => { allow = resolve; }));
  await turns();
  disk.permission = "granted";
  assert.deepEqual(await save(disk, name, "other tab"), { lastModified: 2 });
  allow();
  assert.equal(await asking, null, "the answer comes after the other save, which this one then sees");
});

test("a failed write lets the file go", async () => {
  const disk = newDisk(), name = freshName();
  const broken: FileHandle = { ...tabHandle(disk, name), createWritable: async () => ({ write: async () => {}, close: async () => { throw new Error("disk full"); } }) };
  await assert.rejects(writeToHandle(broken, "x"), /disk full/);
  assert.deepEqual(await save(disk, name, "next"), { lastModified: 2 });
});

test("a slow close makes the waiting write give up at the limit and the lock is reusable", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const disk = newDisk(), name = freshName();
    let thaw = (): void => {};
    disk.closeWaits = new Promise((resolve) => { thaw = resolve; });
    const frozen = save(disk, name, "frozen");
    await turns();
    disk.closeWaits = null;
    let done = false;
    const other = save(disk, name, "other").finally(() => { done = true; });
    await turns();
    mock.timers.tick(2999);
    await turns();
    assert.equal(done, false);
    mock.timers.tick(1);
    try {
      assert.equal(await other, "busy");
      assert.equal(disk.text, "old");
    } finally {
      thaw();
      assert.deepEqual(await frozen, { lastModified: 2 });
    }
    const release = await lockFile({ name });
    assert.ok(typeof release === "function", "the save that gave up left no lock and no place in the line");
    release();
  } finally {
    mock.timers.reset();
  }
});

test("a lock granted after the limit is let go at once", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let grant: (() => unknown) | null = null;
    const slow = { request: (_name: string, _options: unknown, held: () => unknown) => { grant = held; return new Promise(() => {}); } } as unknown as FileLocks;
    const asked = lockFile({ name: "a.md" }, slow);
    mock.timers.tick(3000);
    assert.equal(await asked, "busy");
    assert.equal((grant as unknown as () => unknown)(), undefined);
  } finally {
    mock.timers.reset();
  }
});

test("without Web Locks a save still checks for an outside write before close", async () => {
  assert.equal(await lockFile({ name: "a.md" }, { request: () => { throw new Error("SecurityError"); } } as unknown as FileLocks), null);
  assert.equal(await lockFile({ name: "a.md" }, { request: () => Promise.reject(new Error("refused")) } as unknown as FileLocks), null);
  const own = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  try {
    const disk = newDisk();
    disk.lastModified = 5;
    assert.equal(await save(disk, freshName(), "waiting tab"), null);
    assert.deepEqual([disk.lastModified, disk.text], [5, "old"]);
  } finally {
    if (own) Object.defineProperty(globalThis, "navigator", own);
  }
});

test("a desktop handle takes no lock, because the main process keeps its file to one tab", async () => {
  assert.equal(await lockFile({ name: "a.md", holdSave: () => {} } as { name: string }), null);
});

test("one file has one lock name whatever the spelling of its case or accents", () => {
  assert.equal(fileLockName("Caf\u00e9.MD"), fileLockName("cafe\u0301.md"));
  assert.notEqual(fileLockName("a.md"), fileLockName("b.md"));
});
