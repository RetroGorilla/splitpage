import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { lockFile } from "../../../src/adapters/files/file-lock.ts";
import { checkFileConflict, existingTarget, fileFingerprint, holdsWrite, isAbort, sameFile, writeToHandle } from "../../../src/adapters/files/file-target.ts";
import type { FileHandle } from "../../../src/adapters/files/file-target.ts";
import type { Home } from "../../../src/application/location/document-location.ts";
import type { NotSavedReason } from "../../../src/application/recovery/not-saved-offer.ts";
import type { ActiveWrite, SaveJob, WriterResult } from "../../../src/application/save/coordinator.ts";
import { mountFileSaving } from "../../../src/application/save/file-saving.ts";
import type { FileSaveRequest, FileSaveTarget, FileSavingPorts } from "../../../src/application/save/file-saving-ports.ts";
import { createSessionCapabilities } from "../../../src/application/session/capabilities.ts";
import type { OperationContext } from "../../../src/application/session/operation.ts";
import { buildExportDocument } from "../../../src/core/document/export-document.ts";
import type { ValidatedDocument } from "../../../src/core/document/validated.ts";
import { migrateRows } from "../../../src/core/migrate.ts";
import { fakeMigration } from "../../core/migrate-ports.ts";
import { fakeNotices } from "../../features/fakes.ts";

const NAME = "picked.md";
const SAVED_ID = "d0123456789abcdef0123456789abcdef";
const OTHER_ID = "d00000000000000000000000000000000";
const NO_HOME = { kind: "none" } as Home;
const CAPTURED = "Captured words.";
const ELSEWHERE = "Written by someone else.";
const BUSY = "Another tab is still saving a file named picked.md. Try saving again in a moment.";

type Stage = "picker" | "earlier write" | "first read" | "assets" | "files question" | "createWritable" | "write" | "lock" | "last read" | "close" | "download";
type Target = "browser" | "desktop";

interface Disk { text: string; lastModified: number }

const ALLOWED = createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) });

function script(docId: string, audioText: string): ValidatedDocument {
  return migrateRows({ title: "Pilot", docId, rev: 2, rows: [{ id: "r1", visualText: "Wide", audioText }] }, fakeMigration().ports);
}

function saveHeldAt(held: Stage, target: Target | "download") {
  const arrived = Promise.withResolvers<undefined>();
  const go = Promise.withResolvers<undefined>();
  const log: string[] = [];
  const toasts: string[] = [];
  const kept: [string, string, string | undefined, NotSavedReason, number][] = [];
  const disk: Disk = { text: "On disk.", lastModified: 1000 };
  const state = { doc: script(SAVED_ID, CAPTURED), epoch: 7, home: NO_HOME, replaced: false, alive: true, unsaved: true };
  let failure: Error | null = null;
  let passed = false, reads = 0, failingReads = 0, wrote = false;
  let sameEntry: (() => Promise<void>) | null = null;

  async function reach(stage: Stage): Promise<void> {
    if (stage !== held || passed) return;
    passed = true;
    arrived.resolve(undefined);
    await go.promise;
    if (!failure) return;
    if (stage === "first read" || stage === "last read") failingReads = 1;
    throw failure;
  }

  function handleOf(on: Disk, name = NAME): FileHandle {
    const shared = {
      name, disk: on,
      isSameEntry: async (other: { readonly disk?: Disk }) => { await sameEntry?.(); return other.disk === on; },
      createWritable: async () => {
        await reach("createWritable");
        log.push("open");
        let body = "";
        return {
          write: async (given: unknown) => { await reach("write"); body = String(given); wrote = true; },
          close: async () => { await reach("close"); on.text = body; on.lastModified += 1000; log.push("commit"); },
          abort: async () => { log.push("abort"); }
        };
      },
      getFile: async () => {
        if (failingReads) { failingReads--; throw new Error("unreadable"); }
        await reach(wrote ? "last read" : reads++ ? "download" : "first read");
        return new File([on.text], name, { lastModified: on.lastModified });
      }
    };
    return target === "desktop"
      ? Object.assign(shared, { holdSave: () => {}, stat: async () => ({ lastModified: on.lastModified, size: on.text.length }) })
      : shared;
  }

  const picked = handleOf(disk);
  const earlier = { closing: true, handle: handleOf(disk) };
  const ports: FileSavingPorts = {
    capability: ALLOWED,
    edits: { edit: () => { throw new Error("unexpected title change"); } },
    history: { amendRows: () => "unchanged", hold: () => () => {}, reset: () => {} },
    copies: {
      keep: (doc, name, reason, epoch) => {
        log.push("keep");
        kept.push([doc.docId, String(doc.rows[0]?.audioText), name, reason, epoch ?? -1]);
        return Promise.resolve();
      },
      saved: () => {}
    },
    deferred: { copyHistory: () => {}, syncIdentity: () => {}, setBaseline: () => {} },
    ids: { docId: () => { throw new Error("unexpected fork"); } },
    clock: { nowIso: () => "2026-12-29T00:00:00.000Z" },
    document: { current: () => state.doc, epoch: () => state.epoch, stamp: () => null },
    location: {
      home: () => state.home,
      fileHome: () => state.home.kind === "file" ? state.home : null,
      setHome: (kind, fields) => { state.home = { kind, ...fields } as Home; return state.home; },
      amendHome: (record, fields) => Object.assign(record, fields),
      writtenOut: () => false,
      markWrittenOut: () => {}
    },
    lastFile: { remember: () => Promise.resolve() },
    pictures: { ensureBytes: async () => { await reach("assets"); return []; } },
    exports: { captureExportDocument: (opts) => buildExportDocument(state.doc, "2026-12-29T00:00:00.000Z", { production: [], commentNumbers: {}, broll: [] }, opts) },
    formats: {
      buildSplitpage: () => { throw new Error("unexpected format"); },
      buildMarkdown: (doc) => String(doc.document.rows[0]?.audioText),
      imagesMissing: () => []
    },
    files: {
      dialogs: () => ({ desktop: null, browser: null }),
      pick: async (): Promise<FileSaveTarget> => {
        await reach("picker");
        return target === "download" ? { kind: "download" } : { kind: "handle", handle: picked, picked: true };
      },
      existing: (handle) => existingTarget(handle as FileHandle),
      checkConflict: (handle, lastModified, size) => checkFileConflict(handle as FileHandle, lastModified, size),
      write: (handle, body, ...rest) => writeToHandle(handle as FileHandle, body, ...rest),
      holds: (handle, body, lastModified) => holdsWrite(handle as FileHandle, body, lastModified),
      same: sameFile,
      fingerprint: fileFingerprint,
      hold: () => {},
      release: () => { log.push("release"); },
      isAbort
    },
    delivery: { deliver: async () => { await reach("download"); log.push("commit"); return true; } },
    saves: {
      policy: () => ({ enabled: () => false }),
      confirmSavedNow: () => {}, markUnsaved: () => {}, autoSaveNewer: () => {}, halt: () => {}, resume: () => {},
      changes: () => 4,
      unsaved: () => state.unsaved,
      writing: (): readonly ActiveWrite[] => held === "earlier write"
        ? [{ identity: earlier, settled: reach("earlier write").then(() => ({ kind: "cancelled" })) }] : []
    },
    notices: { show: (message, kind, sticky) => { toasts.push(message); return fakeNotices().notices.show(message, kind, sticky); }, imagesLeftOut: () => {}, downloaded: () => {} },
    preferences: { editorName: () => "Editor", autosave: () => false },
    page: { getElementById: () => null },
    bundles: { beginSave: () => ({ drained: null, ask: async () => { await reach("files question"); return []; }, end: () => {} }) }
  };
  const job: SaveJob<FileSaveRequest> = {
    request: { kind: held === "files question" ? "saveAs" : "save" },
    generation: 1,
    operation: () => ({}) as OperationContext,
    owns: () => state.alive && !state.replaced,
    sameDocument: () => state.alive && !state.replaced,
    alive: () => state.alive,
    moved: () => {}, writesTo: () => {}, writesInPlace: () => {},
    landed: (steps) => { if (state.alive && !state.replaced) steps.current(); else steps.obsolete(); }
  };

  return {
    disk, state, log, toasts, kept, handleOf,
    replaceWith: (home: Home) => {
      state.replaced = true;
      state.doc = script(OTHER_ID, "Another script.");
      state.epoch++;
      state.home = home;
    },
    homeOn: (on: Disk, name = NAME) => ({ kind: "file", handle: handleOf(on, name), format: "md", name, lastModified: on.lastModified }) as unknown as Home,
    changeOnDisk: () => { disk.text = ELSEWHERE; disk.lastModified++; },
    onSameEntry: (run: () => Promise<void>) => { sameEntry = run; },
    run: async (during: () => void, fails: Error | null = null): Promise<WriterResult> => {
      const unlock = held === "lock" ? await lockFile({ name: NAME }) : null;
      const mounted = mountFileSaving(ports);
      const { locks } = navigator;
      const request = locks.request.bind(locks) as (...given: unknown[]) => Promise<unknown>;
      const asking = mock.method(locks, "request", (...given: unknown[]) => {
        const asked = request(...given);
        if (held === "lock") { passed = true; arrived.resolve(undefined); }
        return asked;
      });
      if (held === "lock") mock.timers.enable({ apis: ["setTimeout"] });
      const saving = mounted.destination().write(job);
      try {
        await Promise.race([arrived.promise, saving]);
        assert.ok(passed, "setup: the save waits at " + held);
        if (held === "lock") assert.ok(wrote && typeof unlock === "function", "setup: the save waits for the lock");
        during();
        failure = fails;
        if (held === "lock" && fails) mock.timers.tick(3000);
        else if (typeof unlock === "function") unlock();
        go.resolve(undefined);
        return await saving;
      } finally {
        go.resolve(undefined);
        if (typeof unlock === "function") unlock();
        mock.timers.reset();
        // why: a save still running would report to the ports the next test mounts
        await Promise.allSettled([saving]);
        asking.mock.restore();
        mounted.dispose();
      }
    }
  };
}

type Saving = ReturnType<typeof saveHeldAt>;
type Ending = readonly [outcome: WriterResult["kind"], why: NotSavedReason | null];

const SAVES: Ending = ["saved", null];
const OPEN: Ending = ["cancelled", "open"];
const CHANGED: Ending = ["cancelled", "changed"];
const CHANGED_AT_CLOSE: Ending = ["refused", "changed"];
const FAILED: Ending = ["failed", { failed: "disk full" }];

const EVENTS = {
  "another script opens": (h: Saving) => { h.replaceWith(NO_HOME); },
  "a different file opens": (h: Saving) => { h.replaceWith(h.homeOn({ text: "Other.", lastModified: 1 }, "other.md")); },
  "the picked file opens": (h: Saving) => { h.replaceWith(h.homeOn(h.disk)); },
  "the picked file changes": (h: Saving) => { h.replaceWith(NO_HOME); h.changeOnDisk(); },
  "the picked file opens and changes": (h: Saving) => { h.changeOnDisk(); h.replaceWith(h.homeOn(h.disk)); },
  "the step fails": (h: Saving) => { h.replaceWith(NO_HOME); },
  "the picked file opens and the step fails": (h: Saving) => { h.replaceWith(h.homeOn(h.disk)); },
  "the picked file changes and the step fails": (h: Saving) => { h.replaceWith(NO_HOME); h.changeOnDisk(); }
} as const;
type Event = keyof typeof EVENTS;

const COMMON = { "another script opens": SAVES, "a different file opens": SAVES, "the picked file opens": OPEN, "the picked file changes": CHANGED, "the picked file opens and changes": OPEN } as const;
const FAILING = { "the step fails": FAILED, "the picked file opens and the step fails": OPEN, "the picked file changes and the step fails": CHANGED } as const;
// why: the file is first read after the picker and earlier writes, so a change before that counts as chosen
const BEFORE_FIRST_READ = { ...COMMON, "the picked file changes": SAVES } as const;

const WAITS: Readonly<Partial<Record<Stage, Readonly<Partial<Record<Event, Ending>>>>>> = {
  "picker": BEFORE_FIRST_READ,
  "earlier write": BEFORE_FIRST_READ,
  "first read": { ...BEFORE_FIRST_READ, "the step fails": CHANGED, "the picked file opens and the step fails": OPEN },
  "assets": { ...COMMON, ...FAILING },
  "files question": { ...COMMON, ...FAILING },
  "createWritable": { ...COMMON, ...FAILING },
  "write": { ...COMMON, ...FAILING },
  "lock": { ...COMMON, "the step fails": ["refused", { failed: BUSY }], "the picked file opens and the step fails": OPEN, "the picked file changes and the step fails": CHANGED },
  "last read": {
    ...COMMON, "the picked file changes": CHANGED_AT_CLOSE, "the picked file opens and changes": CHANGED_AT_CLOSE,
    "the step fails": CHANGED_AT_CLOSE, "the picked file opens and the step fails": CHANGED_AT_CLOSE
  },
  "close": {
    ...COMMON, "the picked file opens": SAVES, "the picked file changes": SAVES, "the picked file opens and changes": SAVES, ...FAILING
  }
};
const BROWSER_ONLY: readonly Stage[] = ["lock", "last read"];

for (const target of ["browser", "desktop"] as const) {
  for (const [stage, endings] of Object.entries(WAITS) as [Stage, Partial<Record<Event, Ending>>][]) {
    if (target === "desktop" && BROWSER_ONLY.includes(stage)) continue;
    for (const [event, [outcome, why]] of Object.entries(endings) as [Event, Ending][]) {
      const ending = why === null ? "is written" : "keeps its text as " + (typeof why === "string" ? why : "failed");
      test(target + ": a replaced first Save waiting at " + stage + " when " + event + " " + ending, { timeout: 5000 }, async () => {
        const h = saveHeldAt(stage, target);
        const before = { ...h.disk };
        const result = await h.run(() => { EVENTS[event](h); Object.assign(before, h.disk); }, event.includes("step fails") ? new Error("disk full") : null);
        assert.equal(result.kind, outcome);
        assert.deepEqual(h.kept, why === null ? [] : [[SAVED_ID, CAPTURED, NAME, why, 7]]);
        assert.equal(h.disk.text, why === null ? CAPTURED : before.text);
        assert.deepEqual(h.toasts, why === null ? ["Saved the previous script to " + NAME] : []);
        assert.deepEqual(h.log.filter((entry) => entry === "release" || entry === "keep"), why === null ? ["release"] : ["release", "keep"]);
        assert.equal(h.log.includes("commit"), why === null);
        if (result.kind === "refused") assert.equal(result.conflict, undefined);
      });
    }
  }
}

test("a first Save whose picker fails after its script was replaced keeps the text without a file name", async () => {
  const h = saveHeldAt("picker", "browser");
  assert.equal((await h.run(() => { h.replaceWith(NO_HOME); }, new Error("disk full"))).kind, "failed");
  assert.deepEqual(h.kept, [[SAVED_ID, CAPTURED, undefined, { failed: "disk full" }, 7]]);
  assert.deepEqual(h.toasts, []);
});

for (const [stage, fails, outcome, why] of [
  ["picker", false, "cancelled", "not-downloaded"],
  ["assets", false, "cancelled", "not-downloaded"],
  ["assets", true, "failed", { failed: "disk full" }],
  ["download", false, "saved", null],
  ["download", true, "failed", { failed: "disk full" }]
] as const) {
  test("a first Save with no picker, replaced while it waits at " + stage + (fails ? " and that step fails" : "") + ", ends " + outcome, async () => {
    const h = saveHeldAt(stage, "download");
    assert.equal((await h.run(() => { h.replaceWith(NO_HOME); }, fails ? new Error("disk full") : null)).kind, outcome);
    assert.deepEqual(h.kept, why === null ? [] : [[SAVED_ID, CAPTURED, undefined, why, 7]]);
    assert.deepEqual(h.log.filter((entry) => entry !== "keep"), why === null ? ["commit"] : []);
    assert.deepEqual(h.toasts, []);
  });
}

for (const stage of Object.keys(WAITS) as Stage[]) {
  test("a first Save with nothing unsaved, replaced while it waits at " + stage + ", keeps no text", { timeout: 5000 }, async () => {
    const h = saveHeldAt(stage, "browser");
    h.state.unsaved = false;
    const landed = stage === "close";
    assert.equal((await h.run(() => { h.replaceWith(NO_HOME); })).kind, landed ? "saved" : "cancelled");
    assert.deepEqual(h.kept, []);
    assert.equal(h.disk.text, landed ? CAPTURED : "On disk.");
    assert.deepEqual(h.toasts, [landed ? "Saved to " + NAME
      : "Nothing was saved to " + NAME + ", because another script or version was opened before the file was written."]);
  });

  test("a first Save stopped with its owner while it waits at " + stage + " keeps no text and says nothing", { timeout: 5000 }, async () => {
    const h = saveHeldAt(stage, "browser");
    const landed = stage === "close";
    assert.equal((await h.run(() => { h.state.alive = false; })).kind, landed ? "saved" : "cancelled");
    assert.deepEqual(h.kept, []);
    assert.equal(h.disk.text, landed ? CAPTURED : "On disk.");
    assert.deepEqual(h.toasts, landed ? ["Saved the previous script to " + NAME] : []);
  });
}

for (const [during, happens, outcome, why] of [
  ["the picked file opens", (h: Saving) => { h.state.home = h.homeOn(h.disk); }, "cancelled", "open"],
  ["the picked file opens and changes", (h: Saving) => { h.changeOnDisk(); h.state.home = h.homeOn(h.disk); }, "refused", "changed"],
  ["the picked file changes", (h: Saving) => { h.changeOnDisk(); }, "refused", "changed"],
  ["a third file opens", (h: Saving) => { h.state.home = h.homeOn({ text: "Third.", lastModified: 1 }, "third.md"); }, "saved", null],
  ["the new script is left for one with no file", (h: Saving) => { h.state.home = NO_HOME; }, "saved", null]
] as const) {
  test("a different file opens during the last read and " + during + " while the two are compared", { timeout: 5000 }, async () => {
    const h = saveHeldAt("last read", "browser");
    let compared = 0, onDisk = "";
    h.onSameEntry(async () => { if (++compared === 1) { happens(h); onDisk = h.disk.text; } });
    const result = await h.run(() => { EVENTS["a different file opens"](h); });
    assert.ok(compared >= 1, "setup: the opened file was compared");
    assert.equal(result.kind, outcome);
    assert.deepEqual(h.kept.map(([, , , reason]) => reason), why === null ? [] : [why]);
    assert.equal(h.disk.text, why === null ? CAPTURED : onDisk);
    assert.equal(h.log.includes("commit"), why === null);
  });
}

test("a home that changes while the two files are compared is compared again", async () => {
  for (const reopened of [true, false]) {
    const h = saveHeldAt("assets", "browser");
    const other = (): Home => h.homeOn({ text: "Other.", lastModified: 1 }, "other.md");
    let compared = 0;
    h.onSameEntry(async () => { if (++compared === 1) h.state.home = reopened ? h.homeOn(h.disk) : other(); });
    assert.equal((await h.run(() => { h.replaceWith(other()); })).kind, reopened ? "cancelled" : "saved");
    assert.deepEqual(h.kept.map(([, , , why]) => why), reopened ? ["open"] : []);
    assert.ok(compared >= 2);
  }
});
