import { test } from "node:test";
import assert from "node:assert/strict";
import { checkFileConflict, existingTarget, fileFingerprint, fileVersion, holdsWrite, isAbort, pickTarget, holdSave, releasePick, sameFile, writeToHandle } from "../../../src/adapters/files/file-target.ts";
import type { FileHandle, FileWritable } from "../../../src/adapters/files/file-target.ts";

interface Fake extends FileHandle {
  readonly log: string[];
}

function fakeHandle(name: string, opts: { closeAnswer?: unknown; stat?: number | Error; failAt?: string } = {}): Fake {
  const log: string[] = [];
  const writable: FileWritable = {
    write: async (body) => {
      log.push("write:" + String(body));
      if (opts.failAt === "write") throw new Error("disk full");
    },
    close: async () => {
      log.push("close");
      if (opts.failAt === "close") throw new Error("disk full");
      return opts.closeAnswer;
    }
  };
  return {
    name: name,
    log: log,
    createWritable: async () => {
      log.push("createWritable");
      return writable;
    },
    getFile: async () => {
      log.push("getFile");
      if (opts.stat instanceof Error) throw opts.stat;
      return { lastModified: opts.stat === undefined ? 42 : opts.stat };
    }
  };
}

const abort = (): Error => Object.assign(new Error("aborted"), { name: "AbortError" });

test("a write takes the timestamp the close answers and reads nothing after it", async () => {
  const h = fakeHandle("a.md", { closeAnswer: { lastModified: 7 } });
  assert.deepEqual(await writeToHandle(h, "body"), { lastModified: 7 });
  assert.deepEqual(h.log, ["createWritable", "write:body", "close"]);
});

test("a close that answers no timestamp is followed by one read of the file", async () => {
  const h = fakeHandle("a.md", { closeAnswer: undefined, stat: 99 });
  assert.deepEqual(await writeToHandle(h, "body"), { lastModified: 99 });
  assert.deepEqual(h.log, ["createWritable", "write:body", "close", "getFile"]);
  const odd = fakeHandle("b.md", { closeAnswer: { lastModified: "soon" }, stat: 5 });
  assert.deepEqual(await writeToHandle(odd, "x"), { lastModified: 5 });
});

test("a read that fails after a good write leaves the timestamp unknown, not the write failed", async () => {
  const h = fakeHandle("a.md", { stat: new Error("gone") });
  assert.deepEqual(await writeToHandle(h, "body"), { lastModified: null });
});

test("a failure at write or close rejects and reads nothing", async () => {
  for (const at of ["write", "close"]) {
    const h = fakeHandle("a.md", { failAt: at });
    await assert.rejects(writeToHandle(h, "body"), /disk full/);
    assert.equal(h.log.includes("getFile"), false, at);
  }
});

test("the desktop dialog is asked first; nothing chosen is cancelled", async () => {
  const chosen = fakeHandle("d.md");
  let browserAsked = false;
  const browser = async (): Promise<Fake> => { browserAsked = true; return fakeHandle("b.md"); };
  assert.deepEqual(await pickTarget({ desktop: async () => chosen, browser: browser }), { kind: "handle", handle: chosen, picked: true });
  assert.deepEqual(await pickTarget({ desktop: async () => null, browser: browser }), { kind: "cancelled" });
  assert.equal(browserAsked, false);
});

test("the browser picker gives a picked handle; an abort is cancelled and other errors pass through", async () => {
  const chosen = fakeHandle("b.md");
  assert.deepEqual(await pickTarget({ desktop: null, browser: async () => chosen }), { kind: "handle", handle: chosen, picked: true });
  assert.deepEqual(await pickTarget({ desktop: null, browser: async () => { throw abort(); } }), { kind: "cancelled" });
  await assert.rejects(pickTarget({ desktop: null, browser: async () => { throw new Error("denied"); } }), /denied/);
  await assert.rejects(pickTarget({ desktop: async () => { throw new Error("ipc"); }, browser: null }), /ipc/);
});

test("with no dialog the target is a download", async () => {
  assert.deepEqual(await pickTarget({ desktop: null, browser: null }), { kind: "download" });
});

test("an existing handle is a target that was not picked", () => {
  const h = fakeHandle("a.md");
  assert.deepEqual(existingTarget(h), { kind: "handle", handle: h, picked: false });
  assert.equal(Object.isFrozen(existingTarget(h)), true);
});

test("only an AbortError counts as an abort", () => {
  assert.equal(isAbort(abort()), true);
  assert.equal(isAbort(new Error("AbortError")), false);
  assert.equal(isAbort(null), false);
  assert.equal(isAbort("AbortError"), false);
});

test("the file-change check passes with no recorded time, passes when the file still has it, and names the newer file otherwise", async () => {
  const same = fakeHandle("a.md", { stat: 42 });
  assert.deepEqual(await checkFileConflict(same, null), { ok: true });
  assert.deepEqual(same.log, [], "with no recorded time it reads nothing");
  assert.deepEqual(await checkFileConflict(same, 42), { ok: true });
  assert.deepEqual(await checkFileConflict(fakeHandle("a.md", { stat: 50 }), 42), { ok: false, current: { lastModified: 50 } });
  assert.deepEqual(await checkFileConflict(fakeHandle("a.md", { stat: 0 }), 42), { ok: true }, "a file with no time of its own is not a change");
});

test("the file-change check reports a file it cannot read as changed, with nothing to compare", async () => {
  assert.deepEqual(await checkFileConflict(fakeHandle("gone.md", { stat: new Error("not found") }), 42), { ok: false, current: null });
});

test("the file-change check tells a refused permission from a file it cannot find", async () => {
  for (const name of ["NotAllowedError", "SecurityError"]) {
    const refused = Object.assign(new Error("not allowed"), { name });
    assert.deepEqual(await checkFileConflict(fakeHandle("locked.md", { stat: refused }), 42), { ok: false, current: null, denied: true }, name);
  }
  const missing = Object.assign(new Error("gone"), { name: "NotFoundError" });
  assert.deepEqual(await checkFileConflict(fakeHandle("gone.md", { stat: missing }), 42), { ok: false, current: null });
});

test("a write's stamp is tied to its bytes only when a fresh read finds that stamp with exactly those bytes", async () => {
  const onDisk = (lastModified: number, text: string): Pick<FileHandle, "getFile"> => ({ getFile: async () => new File([text], "a.md", { lastModified }) });
  assert.equal(await holdsWrite(onDisk(7, "body"), "body", 7), true);
  assert.equal(await holdsWrite(onDisk(7, "other"), "body", 7), false, "another writer's bytes at the same stamp");
  assert.equal(await holdsWrite(onDisk(9, "body"), "body", 7), false, "a newer stamp");
  assert.equal(await holdsWrite(onDisk(7, "body"), "body", null), false, "an unknown stamp");
  assert.equal(await holdsWrite(fakeHandle("a.md", { stat: 7 }), "body", 7), false, "a read with no text");
  assert.equal(await holdsWrite(fakeHandle("a.md", { stat: new Error("gone") }), "body", 7), false, "a read that fails");
});

test("a write settles before each check, and stops before the next step when the save no longer owns it", async () => {
  const h = fakeHandle("a.md");
  let owned = true;
  const settled: string[] = [];
  const written = await writeToHandle(h, "body", { stillSaving: () => owned, settle: async () => {
    settled.push(h.log.at(-1) ?? "");
    if (h.log.at(-1) === "write:body") owned = false;
  } });
  assert.equal(written, null);
  assert.deepEqual(settled, ["createWritable", "write:body"]);
  assert.equal(h.log.includes("close"), false, "a write that stopped never closes");
});

test("a settle that throws once the writable is acquired aborts it and rejects, before anything is written", async () => {
  const log: string[] = [];
  const handle = Object.assign(fakeHandle("a.md"), {
    createWritable: async () => ({
      write: async () => { log.push("write"); },
      close: async () => { log.push("close"); },
      abort: async () => { log.push("abort"); }
    })
  });
  await assert.rejects(writeToHandle(handle, "body", { stillSaving: () => true, settle: async () => { throw new Error("owner stopped"); } }), /owner stopped/);
  assert.deepEqual(log, ["abort"]);
});

test("two handles name the same file when they are one object or the handle says so; a check that throws counts as the same", async () => {
  const a = fakeHandle("a.md");
  const b = fakeHandle("a.md");
  assert.equal(await sameFile(a, a), true);
  assert.equal(await sameFile(a, b), false, "a handle with no check is only itself");
  const asks = (answer: unknown) => Object.assign(fakeHandle("a.md"), { isSameEntry: async (other: unknown) => answer instanceof Error ? Promise.reject(answer) : other === b && answer });
  assert.equal(await sameFile(asks(true), b), true);
  assert.equal(await sameFile(asks(false), b), false);
  assert.equal(await sameFile(asks(new Error("gone")), b), true, "an unknown answer keeps the write off the file");
});

test("a file's version is its time and size, from stat where the handle has one; a missing file is none and an unreadable one unknown", async () => {
  assert.equal(await fileVersion(fakeHandle("a.md", { stat: 7 })), "7:0");
  const stats = (answer: unknown) => Object.assign(fakeHandle("a.md"), { stat: async () => answer instanceof Error ? Promise.reject(answer) : answer });
  assert.equal(await fileVersion(stats({ lastModified: 9, size: 4 })), "9:4");
  assert.equal(await fileVersion(stats(null)), "none", "a desktop file that does not exist yet");
  assert.equal(await fileVersion(fakeHandle("a.md", { stat: Object.assign(new Error("gone"), { name: "NotFoundError" }) })), "none");
  assert.equal(await fileVersion(fakeHandle("a.md", { stat: new Error("denied") })), "unknown");
  assert.equal(await fileVersion(stats(new Error("denied"))), "unknown");
});

test("a file's fingerprint adds a hash of its content, so a change keeping the time and size is seen", async () => {
  const holding = (text: string, stat: unknown = { lastModified: 9, size: text.length }) => Object.assign(fakeHandle("a.md"), {
    stat: async () => stat instanceof Error ? Promise.reject(stat) : stat,
    getFile: async () => new File([text], "a.md", { lastModified: 9 })
  });
  const first = await fileFingerprint(holding("abcd"));
  assert.equal(first, "9:4:88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589");
  assert.equal(await fileFingerprint(holding("abcd")), first, "the same content reads the same");
  assert.notEqual(await fileFingerprint(holding("abce")), first, "same time and size, different content");
  assert.equal(await fileFingerprint(holding("", null)), "none", "a missing file is not read");
  assert.equal(await fileFingerprint(holding("abcd", new Error("denied"))), "unknown");
  const unreadable = Object.assign(holding("abcd"), { getFile: async () => { throw new Error("denied"); } });
  assert.equal(await fileFingerprint(unreadable), "unknown", "a file whose content cannot be read is never unchanged");
  const gone = Object.assign(holding("abcd"), { getFile: async () => { throw Object.assign(new Error("gone"), { name: "NotFoundError" }); } });
  assert.equal(await fileFingerprint(gone), "none");
});

test("a fingerprint read while the file changes is read again, and is unknown when the file will not settle", async () => {
  const changing = (stamps: number[]) => {
    let reads = 0;
    let asked = 0;
    const handle = Object.assign(fakeHandle("a.md"), {
      stat: async () => ({ lastModified: stamps[Math.min(asked++, stamps.length - 1)], size: 4 }),
      getFile: async () => new File([reads++ ? "wxyz" : "abcd"], "a.md", { lastModified: 9 })
    });
    return { handle, reads: () => reads };
  };
  const once = changing([9, 10]);
  const settled = await fileFingerprint(once.handle);
  assert.equal(once.reads(), 2);
  assert.equal(settled, await fileFingerprint(Object.assign(fakeHandle("a.md"), {
    stat: async () => ({ lastModified: 10, size: 4 }),
    getFile: async () => new File(["wxyz"], "a.md", { lastModified: 10 })
  })), "the stamp and the bytes are from the same state");
  assert.equal(await fileFingerprint(changing([9, 10, 11]).handle), "unknown");
});

test("the file fingerprint also reads file snapshots from another window", async () => {
  const file = new File(["abcd"], "a.md", { lastModified: 9 });
  const handle = Object.assign(fakeHandle("a.md"), {
    getFile: async () => ({ lastModified: file.lastModified, size: file.size, arrayBuffer: () => file.arrayBuffer() })
  });
  assert.equal(await fileFingerprint(handle), "9:4:88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589");
});

test("the pre-close check sees a different size even if the file's timestamp stayed the same", async () => {
  const first = new File(["old"], "a.md", { lastModified: 9 });
  const later = new File(["new words"], "a.md", { lastModified: 9 });
  const opening = await checkFileConflict({ getFile: async () => first }, 9);
  assert.deepEqual(opening, { ok: true, size: 3 });
  assert.deepEqual(await checkFileConflict({ getFile: async () => later }, 9, 3), { ok: false, current: later });
});

test("an empty picked file has a fingerprint without reading its body", async () => {
  const empty = new File([], "a.md", { lastModified: 9 });
  let reads = 0;
  const handle = Object.assign(fakeHandle("a.md"), { getFile: async () => { reads++; return empty; } });
  assert.equal(await fileFingerprint(handle), "9:0");
  assert.equal(reads, 1);
});

test("holding the file a save is about to write asks the handle once where it can, and a browser handle or a failing hold changes nothing", () => {
  const held: string[] = [];
  holdSave(Object.assign(fakeHandle("a.md"), { holdSave: () => { held.push("a.md"); }, releasePick: () => { held.push("released"); } }));
  assert.deepEqual(held, ["a.md"]);
  assert.doesNotThrow(() => holdSave(fakeHandle("b.md")), "a browser handle has nothing to hold");
  assert.doesNotThrow(() => holdSave(Object.assign(fakeHandle("c.md"), { holdSave: () => { throw new Error("bridge gone"); } })));
});

test("letting go of a pick asks the handle once where it can, and a browser handle or a failing release changes nothing", () => {
  const released: string[] = [];
  releasePick(Object.assign(fakeHandle("a.md"), { releasePick: () => { released.push("a.md"); } }));
  assert.deepEqual(released, ["a.md"]);
  assert.doesNotThrow(() => releasePick(fakeHandle("b.md")), "a browser handle has nothing to release");
  assert.doesNotThrow(() => releasePick(Object.assign(fakeHandle("c.md"), { releasePick: () => { throw new Error("bridge gone"); } })));
});

test("a write the browser aborts is a failed write that says the browser blocked the file", async () => {
  for (const step of ["createWritable", "write", "close"]) {
    const reach = async (op: string): Promise<void> => { if (op === step) throw abort(); };
    const handle = {
      kind: "file" as const, name: "blocked.splitpage",
      getFile: async () => new File([""], "blocked.splitpage"),
      createWritable: async () => {
        await reach("createWritable");
        return { write: () => reach("write"), close: () => reach("close"), abort: async () => {} };
      }
    };
    await assert.rejects(writeToHandle(handle, "words"), { name: "Error", message: "the browser blocked the file" }, step);
  }
});

test("a picker refused for want of a click says so, and any other refusal keeps its own words", async () => {
  const refuse = (message: string) => ({ desktop: null, browser: async () => { throw new DOMException(message, "SecurityError"); } });
  await assert.rejects(pickTarget(refuse("Must be handling a user gesture to show a file picker.")),
    { message: "the browser only opens the file picker right after a click, so try again" });
  await assert.rejects(pickTarget(refuse("Cross origin sub frames aren't allowed to show a file picker.")), { name: "SecurityError" });
});
