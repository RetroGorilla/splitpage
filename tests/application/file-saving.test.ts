import type { FileSaveCheck } from "../../src/application/files/local-file-access.ts";
import { createSessionCapabilities } from "../../src/application/session/capabilities.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mountFileSaving, obsoleteSaveText } from "../../src/application/save/file-saving.ts";
import type { FileSaveHandle, FileSaveTarget, FileSavingMount, FileSavingPorts } from "../../src/application/save/file-saving-ports.ts";
import type { Home } from "../../src/application/location/document-location.ts";
import { buildExportDocument } from "../../src/core/document/export-document.ts";
import type { ExportDocument, ExportReadModels } from "../../src/core/document/export-document.ts";
import type { BundledPathLink } from "../../src/core/document/gallery.ts";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import { fakeNotices } from "../features/fakes.ts";
import { createNotSavedCopies } from "../../src/application/recovery/not-saved-copies.ts";
import type { OperationContext } from "../../src/application/session/operation.ts";
import type { SaveJob, WriterResult } from "../../src/application/save/coordinator.ts";
import type { FileSaveRequest } from "../../src/application/save/file-saving-ports.ts";

interface Setup {
  readonly home?: Home;
  readonly writtenOut?: boolean;
  readonly pick?: FileSaveTarget | { readonly kind: "cancelled" };
  readonly check?: FileSaveCheck;
  readonly writeFails?: Error;
  readonly delivered?: boolean;
  readonly autosave?: boolean;
  readonly onDesktop?: boolean;
  readonly handover?: boolean;
  readonly ask?: readonly BundledPathLink[] | null;
  readonly rows?: readonly unknown[];
}

const NO_MODELS: ExportReadModels = { production: [], commentNumbers: {}, broll: [] };
const OLD_ID = "d0123456789abcdef0123456789abcdef";
const NEW_ID = "dfedcba9876543210fedcba9876543210";

function fileHandle(name: string): FileSaveHandle {
  return { name };
}

function harness(setup: Setup = {}) {
  const log: string[] = [];
  const toasts: string[] = [];
  const built: ExportDocument[] = [];
  const drains: ((ok: boolean) => void)[] = [];
  const state = { home: setup.home ?? ({ kind: "none" } as Home), writtenOut: setup.writtenOut ?? false, changes: 4, menuOn: true, holding: 0 };
  const heldAt: string[] = [];
  const savedCopies: [string, number, number][] = [];
  const resets: string[] = [];
  const doc = migrateRows({ title: "Pilot Script", docId: OLD_ID, rev: 2, rows: setup.rows ?? [] }, fakeMigration().ports);
  const menu = {
    attributes: {} as Record<string, string>,
    classes: new Set<string>(),
    setAttribute: (name: string, value: string) => { menu.attributes[name] = value; },
    classList: { toggle: (token: string, force?: boolean) => { if (force) menu.classes.add(token); else menu.classes.delete(token); return !!force; } }
  };
  const ports: FileSavingPorts = {
    capability: createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }),
    edits: { edit: (command) => {
      const plan = command.plan(doc, createSessionCapabilities("standalone", { edit: () => ({ allowed: true }), comment: () => ({ allowed: true }) }));
      if (!plan || "refused" in plan) return false;
      plan.apply(doc);
      state.changes++;
      return true;
    } },
    history: {
      amendRows: (fix) => {
        const before = JSON.stringify(doc.rows);
        fix(doc.rows as unknown as Parameters<typeof fix>[0]);
        log.push("amendRows");
        if (JSON.stringify(doc.rows) === before) return "unchanged";
        state.changes++;
        return "applied";
      },
      hold: () => { state.holding++; return () => { state.holding--; }; },
      reset: () => { resets.push(state.holding ? "held" : "free"); }
    },
    copies: {
      keep: (_doc, name) => { log.push("keep:" + name); return Promise.resolve(); },
      saved: (docId, changes, epoch) => { savedCopies.push([docId, changes, epoch]); }
    },
    deferred: {
      copyHistory: (fromId, toId) => { log.push("copyHistory:" + fromId + ">" + toId); },
      syncIdentity: () => { log.push("syncIdentity"); },
      setBaseline: (published, reason) => { log.push("setBaseline:" + (published as { rev: number }).rev + ":" + reason); }
    },
    ids: { docId: () => { log.push("mintDocId"); return NEW_ID; } },
    clock: { nowIso: () => "2026-10-26T00:00:00.000Z" },
    document: {
      current: () => doc,
      epoch: () => 7,
      stamp: (stamp) => { log.push("stamp:" + stamp.name); return null; }
    },
    location: {
      home: () => state.home,
      fileHome: () => (state.home.kind === "file" ? state.home : null),
      setHome: (kind, fields) => { state.home = { kind, ...fields } as Home; log.push("setHome:" + kind); return state.home; },
      amendHome: (record, fields) => { log.push("amendHome:" + Object.keys(fields).join(",")); Object.assign(record, fields); return record; },
      writtenOut: () => state.writtenOut,
      markWrittenOut: (on) => { state.writtenOut = on; log.push("markWrittenOut:" + on); }
    },
    lastFile: { remember: (handle) => { log.push("remember:" + handle.name); return Promise.resolve(); } },
    pictures: { ensureBytes: (shas) => { log.push("ensureBytes:" + shas.length); return Promise.resolve([]); } },
    exports: {
      captureExportDocument: (opts) => {
        log.push("capture:" + String(opts && opts.docId) + ":" + String(opts && opts.stamp && opts.stamp.rev) + ":" + String(opts && opts.stamp && opts.stamp.lastEditedBy));
        return buildExportDocument(doc, "2026-10-26T00:00:00.000Z", NO_MODELS, opts);
      }
    },
    formats: {
      buildSplitpage: () => { log.push("build:splitpage"); return "{}"; },
      buildMarkdown: (captured) => { built.push(captured); log.push("build:md"); return "# Pilot"; },
      imagesMissing: () => []
    },
    files: {
      dialogs: (suggestedName, beside) => {
        log.push("dialogs:" + suggestedName + (beside ? " beside " + (beside as FileSaveHandle).name : ""));
        return { desktop: null, browser: null };
      },
      pick: () => { log.push("pick"); return Promise.resolve(setup.pick ?? { kind: "download" }); },
      existing: (handle) => { log.push("existing:" + handle.name); return { kind: "handle", handle, picked: false }; },
      checkConflict: (handle, lastModified) => { log.push("checkConflict:" + handle.name + ":" + String(lastModified)); return Promise.resolve(setup.check ?? { ok: true }); },
      write: (handle, body) => {
        log.push("write:" + handle.name + ":" + body);
        if (state.holding) heldAt.push("write");
        return setup.writeFails ? Promise.reject(setup.writeFails) : Promise.resolve({ lastModified: 77 });
      },
      holds: () => Promise.resolve(true),
      same: (a, b) => Promise.resolve(a === b),
      fingerprint: () => Promise.resolve("1:0"),
      hold: () => {},
      release: () => {},
      isAbort: (error) => !!error && (error as { name?: string }).name === "AbortError"
    },
    delivery: { deliver: (filename, _data, options) => { log.push("deliver:" + filename + ":" + String(options && options.savedMsg)); return Promise.resolve(setup.delivered ?? true); } },
    saves: {
      policy: () => ({ enabled: () => state.menuOn }),
      confirmSavedNow: () => { log.push("confirmSavedNow"); if (state.holding) heldAt.push("confirm"); },
      markUnsaved: () => { log.push("markUnsaved"); },
      autoSaveNewer: () => { log.push("autoSaveNewer"); },
      halt: (reason) => { log.push("halt:" + reason); },
      resume: () => { log.push("resume"); },
      changes: () => state.changes,
      unsaved: () => false,
      writing: () => []
    },
    notices: {
      show: (message) => { toasts.push(message); return { isConnected: true, dismiss: () => {}, removeEventListener: () => {} }; },
      imagesLeftOut: (count, name) => { log.push("imagesLeftOut:" + count + ":" + name); },
      downloaded: () => { log.push("downloaded"); }
    },
    preferences: { editorName: () => "Adam", autosave: () => setup.autosave ?? true },
    page: { getElementById: (id) => (id === "menu-autosave" ? menu : null) },
    bundles: {
      beginSave: () => {
        const ask = (handle: FileSaveHandle, body: string) => {
          if (setup.ask === undefined) return Promise.resolve([]);
          log.push("ask:" + handle.name + ":" + (body.length > 0));
          return Promise.resolve(setup.ask);
        };
        if (!setup.handover) return { drained: null, ask, end: () => {} };
        log.push("drain:" + state.home.kind);
        const drained = new Promise<boolean>((resolve) => { drains.push((ok) => { log.push(ok ? "drained" : "stopped"); resolve(ok); }); });
        return { drained, ask, end: () => { log.push("end"); } };
      }
    }
  };
  const mounted = mountFileSaving(ports) as FileSavingMount;
  return { log, toasts, state, menu, mounted, ports, doc, built, drains, heldAt, resets, savedCopies };
}

function job(kind: string, owns = true) {
  const moves: string[] = [];
  const value: SaveJob<FileSaveRequest> = {
    request: { kind },
    generation: 1,
    operation: () => ({}) as OperationContext,
    owns: () => owns,
    sameDocument: () => true,
    alive: () => true,
    moved: () => { moves.push("moved"); },
    writesTo: () => { moves.push("writesTo"); },
    writesInPlace: () => {},
    landed: (steps) => { if (owns) steps.current(); else steps.obsolete(); }
  };
  return { value, moves };
}

function write(h: ReturnType<typeof harness>, kind: string, owns = true): Promise<WriterResult> {
  return h.mounted.destination().write(job(kind, owns).value);
}

const FILE_HOME = { kind: "file", handle: fileHandle("pilot.md"), format: "md", name: "pilot.md", lastModified: 50 } as unknown as Home;

test("paragraph metadata is captured before asset loading, survives reload, and a failed save leaves live edits intact", async () => {
  for (const fails of [false, true]) {
    const h = harness({ home: { ...FILE_HOME }, writtenOut: true, ...(fails ? { writeFails: new Error("disk full") } : {}) });
    h.doc.rows.push({ id: "paragraph", audioText: "Captured", paragraphStart: true });
    h.doc.paragraphsDecided = true;
    let release = () => {};
    let loading = () => {};
    const reached = new Promise<void>(resolve => { loading = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const ports: FileSavingPorts = { ...h.ports, pictures: { ensureBytes: async () => { loading(); await held; return []; } } };
    h.mounted.dispose();
    const mounted = mountFileSaving(ports) as FileSavingMount;
    try {
      const pending = mounted.destination().write(job("save").value);
      await reached;
      const row = h.doc.rows[0];
      assert.ok(row);
      delete row.paragraphStart;
      row.audioText = "Edited while loading";
      release();
      assert.equal((await pending).kind, fails ? "failed" : "saved");
      const captured = h.built[0]?.document;
      assert.ok(captured);
      const reopened = migrateRows(JSON.parse(JSON.stringify(captured)), fakeMigration().ports);
      assert.equal(reopened.rows[0]?.paragraphStart, true);
      assert.equal(reopened.rows[0]?.audioText, "Captured");
      assert.equal(reopened.paragraphsDecided, true);
      assert.equal(h.doc.rows[0]?.paragraphStart, undefined);
      assert.equal(h.doc.rows[0]?.audioText, "Edited while loading");
      if (fails) assert.equal(h.log.some(line => line.startsWith("setBaseline:")), false);
    } finally { release(); mounted.dispose(); }
  }
});

test("a save reaching serialization late cannot replace the newer save's live picture set", async () => {
  const h = harness({ home: { ...FILE_HOME }, writtenOut: true });
  const sha256 = "a".repeat(64);
  h.doc.rows.push({ id: "picture", imageRef: { sha256, width: 1, height: 1, mime: "image/png" } });
  let release = () => {};
  let loading = () => {};
  const reached = new Promise<void>(resolve => { loading = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const prepared: Array<{ picture: string | undefined; live: readonly string[] | undefined }> = [];
  Object.assign(h.ports.pictures, { ensureBytes: async (shas: readonly string[]) => {
    if (shas.includes(sha256)) { loading(); await held; }
    return [];
  } });
  Object.assign(h.ports.formats, { buildMarkdown: (captured: ExportDocument, live?: readonly string[]) => {
    const picture = (captured.document.rows[0]?.imageRef as { sha256?: string } | null | undefined)?.sha256;
    prepared.push({ picture, live });
    return picture ?? "# Pilot";
  } });
  try {
    const old = write(h, "save", false);
    await reached;
    const row = h.doc.rows[0];
    assert.ok(row);
    row.imageRef = null;
    h.state.changes++;
    h.state.home = { ...FILE_HOME, handle: fileHandle("new.md"), name: "new.md" } as Home;
    assert.equal((await write(h, "save")).kind, "saved");
    release();
    assert.equal((await old).kind, "saved");
    assert.deepEqual(prepared, [{ picture: undefined, live: [] }, { picture: sha256, live: undefined }]);
    assert.ok(h.log.includes("write:pilot.md:" + sha256));
  } finally { release(); h.mounted.dispose(); }
});

test("first picked save writes the filename title and trailing version into the captured document", async () => {
  const h = harness({ pick: { kind: "handle", handle: fileHandle("Headset ad v3.md"), picked: true } });
  h.doc.title = "Untitled Script";
  try {
    assert.equal((await write(h, "save")).kind, "saved");
    assert.equal(h.built[0]?.document.title, "Headset ad");
    assert.equal(h.built[0]?.title, "Headset ad");
    assert.equal(h.built[0]?.document.titleVersion, "v3");
    assert.equal(h.built[0]?.document.titleOrigin, "file");
    assert.equal(h.doc.title, "Headset ad");
    assert.equal(h.doc.titleVersion, "v3");
    assert.equal(h.doc.titleOrigin, "file");
  } finally { h.mounted.dispose(); }
});

test("download-only browsers leave the default title and tag unchanged", async () => {
  const h = harness();
  h.doc.title = "Untitled Script";
  h.doc.titleVersion = "v7";
  try {
    assert.equal((await write(h, "save")).kind, "saved");
    assert.equal(h.doc.title, "Untitled Script");
    assert.equal(h.doc.titleVersion, "v7");
    assert.equal(h.doc.titleOrigin, undefined);
    assert.equal(h.built[0]?.document.title, "Untitled Script");
    assert.equal(h.built[0]?.document.titleVersion, "v7");
  } finally { h.mounted.dispose(); }
});

test("cancelled, failed and obsolete first saves never apply file naming to the live document", async () => {
  for (const kind of ["cancelled", "failed", "obsolete"]) {
    const h = harness({
      pick: kind === "cancelled" ? { kind: "cancelled" } : { kind: "handle", handle: fileHandle("Headset v3.md"), picked: true },
      ...(kind === "failed" ? { writeFails: new Error("disk full") } : {})
    });
    h.doc.title = "Untitled Script";
    try {
      await write(h, "save", kind !== "obsolete");
      assert.equal(h.doc.title, "Untitled Script");
      assert.equal(h.doc.titleVersion, undefined);
      assert.equal(h.doc.titleOrigin, undefined);
      assert.equal(h.state.changes, 4);
      assert.equal(h.state.writtenOut, false);
      assert.equal(h.state.home.kind, "none");
    } finally { h.mounted.dispose(); }
  }
});

test("a displaced first save lets its picked file go before it keeps the text, so a failing snapshot cannot leave the file held", async () => {
  const handle = fileHandle("picked.md");
  const h = harness({ pick: { kind: "handle", handle, picked: true } });
  const { value } = job("save");
  let replaced = false;
  Object.assign(h.ports.saves, { unsaved: () => true });
  Object.assign(h.ports.files, {
    pick: () => {
      replaced = true;
      h.state.home = { ...FILE_HOME, handle } as Home;
      return Promise.resolve({ kind: "handle", handle, picked: true });
    },
    release: (picked: FileSaveHandle) => { h.log.push("release:" + picked.name); }
  });
  Object.assign(h.ports.copies, { keep: () => { h.log.push("keep"); throw new Error("no room for a snapshot"); } });
  try {
    await assert.rejects(h.mounted.destination().write({ ...value, sameDocument: () => !replaced }), /no room for a snapshot/);
    assert.deepEqual(h.log.filter(entry => entry === "keep" || entry.startsWith("release:")), ["release:picked.md", "keep"]);
  } finally { h.mounted.dispose(); }
});

for (const [what, picks, setup, arrange, outcome, name, why, toast] of [
  ["cannot be written", true, { writeFails: new Error("disk full") }, () => {}, "failed", "picked.md", { failed: "disk full" }, "Could not save — disk full."],
  ["cannot be prepared", true, {}, (h: ReturnType<typeof harness>) => { Object.assign(h.ports.formats, { buildMarkdown: () => { throw new Error("no memory"); } }); },
    "failed", "picked.md", { failed: "the file could not be prepared" }, "Could not prepare the file to save."],
  ["was to be downloaded", false, {}, () => {}, "cancelled", undefined, "not-downloaded", null]
] as const) for (const state of ["replaced", "still open", "replaced, with saving off"] as const) {
  test("a first save that " + what + " " + (state === "replaced" ? "hands over the replaced script's text instead of a toast" : "keeps no text of a script that is " + state), async () => {
    const handle = fileHandle("picked.md");
    const h = harness({ ...setup, pick: picks ? { kind: "handle", handle, picked: true } : { kind: "download" } });
    arrange(h);
    const kept: unknown[] = [];
    Object.assign(h.ports.copies, { keep: (doc: { docId: string }, fileName: unknown, reason: unknown) => { kept.push([doc.docId, fileName, reason]); return Promise.resolve(); } });
    Object.assign(h.ports.saves, { unsaved: () => true });
    let replaced = false;
    const { value } = job("save");
    Object.assign(h.ports.pictures, { ensureBytes: () => { replaced = state !== "still open"; return Promise.resolve([]); } });
    if (state === "replaced, with saving off") {
      const saveDestinations = () => replaced ? { allowed: false, reason: "a shared script is open" } : { allowed: true };
      Object.assign(h.ports, { capability: { ...h.ports.capability, saveDestinations } });
    }
    try {
      const result = await h.mounted.destination().write({ ...value, sameDocument: () => !replaced });
      const took = state === "replaced";
      assert.equal(result.kind, took ? outcome : state === "still open" ? (toast ? "failed" : "saved") : "cancelled");
      assert.deepEqual(kept, took ? [[OLD_ID, name, why]] : []);
      assert.deepEqual(h.toasts.filter((text) => /^Could not/.test(text)), state === "still open" && toast ? [toast] : []);
    } finally { h.mounted.dispose(); }
  });
}

test("the owner of refused texts gets one only after its file was let go, and still offers it when its history throws", async () => {
  const handle = fileHandle("picked.md");
  const h = harness({ pick: { kind: "handle", handle, picked: true } });
  h.doc.title = "Untitled Script";
  const { value } = job("save");
  const { notices, shown } = fakeNotices();
  const reported: unknown[] = [];
  const copies = createNotSavedCopies({
    history: {
      keep: () => { h.log.push("keep"); throw new Error("no room for a snapshot"); },
      getHistorySnapshot: () => Promise.resolve(null),
      listDocHistory: () => Promise.reject(new Error("nothing was stored"))
    },
    storage: () => null,
    notices,
    script: { openId: () => null, neverSaved: () => true, unsaved: () => true, base: () => null, changes: () => 0, epoch: () => 7 },
    claims: { take: () => Promise.resolve(true), drop() {} },
    migrate: (raw) => migrateRows(raw, fakeMigration().ports),
    open: () => true,
    now: () => 1,
    report: (error) => { reported.push(error); }
  });
  let replaced = false;
  Object.assign(h.ports.saves, { unsaved: () => true });
  Object.assign(h.ports.files, {
    pick: () => {
      replaced = true;
      h.state.home = { ...FILE_HOME, handle } as Home;
      return Promise.resolve({ kind: "handle", handle, picked: true });
    },
    release: (picked: FileSaveHandle) => { h.log.push("release:" + picked.name); }
  });
  Object.assign(h.ports.copies, { keep: copies.keep });
  try {
    assert.deepEqual(await h.mounted.destination().write({ ...value, sameDocument: () => !replaced }), { kind: "cancelled" });
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.deepEqual(h.log.filter(entry => entry === "keep" || entry.startsWith("release:")), ["release:picked.md", "keep"]);
    assert.deepEqual(reported.map((error) => (error as Error).message), ["no room for a snapshot"]);
    assert.deepEqual(shown.map((item) => [item.message, item.label, item.also?.label]), [[
      "The previous script was not saved to picked.md because that file is open now. Its text could not be kept, so open it as a new script before closing this notice.",
      "Open as a new script", undefined
    ]]);
  } finally { copies.dispose(); h.mounted.dispose(); }
});

test("a save to the open file checks the disk, writes, then confirms the document in order", async () => {
  const h = harness({ home: FILE_HOME, writtenOut: true });
  const result = await write(h, "save");
  assert.deepEqual(result, { kind: "saved" });
  assert.deepEqual(h.log, [
    "resume",
    "capture:null:3:Adam",
    "existing:pilot.md",
    "checkConflict:pilot.md:50",
    "ensureBytes:0",
    "build:md",
    "write:pilot.md:# Pilot",
    "stamp:stamp-edit",
    "setBaseline:3:saveDoc: the bytes just written",
    "amendHome:diskBase,lastModified",
    "markWrittenOut:true",
    "syncIdentity",
    "confirmSavedNow",
    "imagesLeftOut:0:pilot.md"
  ]);
  assert.deepEqual(h.toasts, ["Saved to pilot.md"]);
});

test("a save to the open file holds it before the disk is read and lets that file go once however the save ends", async () => {
  const other = { kind: "file", handle: fileHandle("other.md"), format: "md", name: "other.md" } as unknown as Home;
  const endings: readonly (readonly [string, Setup, WriterResult["kind"]])[] = [
    ["saved", {}, "saved"],
    ["failed", { writeFails: new Error("disk full") }, "failed"],
    ["refused", { check: { ok: false, current: { lastModified: 99 } } }, "refused"]
  ];
  for (const [name, setup, kind] of endings) {
    const h = harness({ home: { ...FILE_HOME }, writtenOut: true, ...setup });
    const held: string[] = [];
    const checkConflict = h.ports.files.checkConflict;
    Object.assign(h.ports.files, {
      hold: (handle: FileSaveHandle) => { held.push("hold:" + handle.name); },
      release: (handle: FileSaveHandle) => { held.push("release:" + handle.name); },
      checkConflict: async (handle: FileSaveHandle, lastModified: number | null | undefined) => {
        assert.deepEqual(held, ["hold:pilot.md"], name);
        await Promise.resolve();
        h.state.home = other;
        return checkConflict(handle, lastModified);
      }
    });
    try {
      assert.equal((await write(h, "save")).kind, kind, name);
      assert.deepEqual(held, ["hold:pilot.md", "release:pilot.md"], name + ": the file the save wrote, not the one the tab has open now");
    } finally { h.mounted.dispose(); }
  }
});

test("a file changed on disk refuses a manual save with the conflict and halts an automatic one", async () => {
  const changed: FileSaveCheck = { ok: false, current: { lastModified: 99 } };
  const manual = harness({ home: FILE_HOME, check: changed });
  assert.deepEqual(await write(manual, "save"), {
    kind: "refused",
    reason: "The file changed on disk since it was opened",
    conflict: { fileName: "pilot.md", current: { lastModified: 99 }, kind: "project" }
  });
  assert.ok(!manual.log.some((line) => line.startsWith("write:")));
  const auto = harness({ home: FILE_HOME, check: changed });
  assert.deepEqual(await write(auto, "autosave"), { kind: "refused", reason: "The file changed on disk since it was opened" });
  assert.ok(!auto.log.includes("resume"));
  assert.ok(auto.log.includes("halt:Autosave is paused — pilot.md changed on disk since it was opened. Press Save to sort it out."));
  assert.ok(!auto.log.some((line) => line.startsWith("write:") || line.startsWith("stamp:")));
});

test("a file whose permission was withdrawn fails the save with an error, not a conflict, and halts an automatic one", async () => {
  const denied: FileSaveCheck = { ok: false, current: null, denied: true };
  const manual = harness({ home: FILE_HOME, check: denied });
  const result = await write(manual, "save");
  assert.equal(result.kind, "failed");
  assert.deepEqual(manual.toasts, ["Could not save — permission to change pilot.md was withdrawn, so use Save a copy or open the file again."]);
  assert.ok(!manual.log.some((line) => line.startsWith("write:") || line.startsWith("stamp:") || line === "confirmSavedNow"));
  assert.ok(!manual.log.some((line) => line.startsWith("halt:")), "a manual save does not halt autosave");
  const auto = harness({ home: FILE_HOME, check: denied });
  assert.equal((await write(auto, "autosave")).kind, "failed");
  assert.ok(!auto.log.some((line) => line.startsWith("write:") || line.startsWith("stamp:")), "nothing was written");
  assert.ok(auto.log.includes("halt:Autosave is paused — the last save failed (permission to change pilot.md was withdrawn, so use Save a copy or open the file again). Press Save to try again."));
});

test("a forced save skips the disk check", async () => {
  const h = harness({ home: FILE_HOME, check: { ok: false, current: null } });
  assert.deepEqual(await write(h, "force"), { kind: "saved" });
  assert.ok(!h.log.some((line) => line.startsWith("checkConflict:")));
});

test("Save a copy suggests a name and type from the open file, and a first Save suggests them from the title", async () => {
  const named = (name: string, format: string) => ({ kind: "file", handle: fileHandle(name), format, name, lastModified: 50 }) as unknown as Home;
  const unheld = { kind: "file", handle: null, format: "splitpage", name: "Demo.splitpage" } as unknown as Home;
  for (const [kind, home, asked, delivered] of [
    ["saveAs", named("01 Demo.splitpage", "splitpage"), "dialogs:01 Demo copy.splitpage beside 01 Demo.splitpage", "deliver:01 Demo copy.splitpage"],
    ["saveAs", named("Old.html", "html"), "dialogs:Old copy.md beside Old.html", "deliver:Old copy.md"],
    ["saveAs", unheld, "dialogs:Demo copy.splitpage", "deliver:Demo copy.splitpage"],
    ["saveAs", undefined, "dialogs:pilot-script.md", "deliver:pilot-script.md"],
    ["save", undefined, "dialogs:pilot-script.md", "deliver:pilot-script.md"],
    ["save", named("Old.html", "html"), "dialogs:pilot-script.md", "deliver:pilot-script.md"]
  ] as const) {
    const h = harness(home ? { home, writtenOut: true } : {});
    try {
      assert.equal((await write(h, kind)).kind, "saved", asked);
      assert.deepEqual(h.log.filter((line) => line.startsWith("dialogs:")), [asked]);
      assert.equal(h.log.find((line) => line.startsWith("deliver:"))?.split(":").slice(0, 2).join(":"), delivered);
    } finally { h.mounted.dispose(); }
  }
});

test("Save As of a written-out script forks its id, retargets to the picked file and remembers it", async () => {
  const picked = fileHandle("copy.splitpage");
  const h = harness({ home: FILE_HOME, writtenOut: true, pick: { kind: "handle", handle: picked, picked: true } });
  const saveAs = job("saveAs");
  assert.deepEqual(await h.mounted.destination().write(saveAs.value), { kind: "saved" });
  assert.deepEqual(h.log, [
    "resume",
    "mintDocId",
    "capture:" + NEW_ID + ":3:Adam",
    "dialogs:pilot copy.md beside pilot.md",
    "pick",
    "ensureBytes:0",
    "build:splitpage",
    "write:copy.splitpage:{}",
    "setHome:file",
    "stamp:stamp-edit",
    "setBaseline:3:saveDoc: the bytes just written",
    "amendHome:diskBase,lastModified",
    "copyHistory:" + OLD_ID + ">" + NEW_ID,
    "stamp:stamp-document-id",
    "markWrittenOut:true",
    "syncIdentity",
    "confirmSavedNow",
    "remember:copy.splitpage",
    "imagesLeftOut:0:copy.splitpage"
  ]);
  assert.deepEqual(saveAs.moves, ["writesTo", "moved", "moved"]);
  assert.deepEqual(h.toasts, ["Saved a new copy: copy.splitpage"]);
});

test("a write that lands after the job lost the document only copies the history", async () => {
  const picked = fileHandle("copy.md");
  const h = harness({ home: FILE_HOME, writtenOut: true, pick: { kind: "handle", handle: picked, picked: true } });
  assert.deepEqual(await write(h, "saveAs", false), { kind: "saved" });
  assert.ok(h.log.includes("copyHistory:" + OLD_ID + ">" + NEW_ID));
  assert.deepEqual(h.savedCopies, [[OLD_ID, 4, 7]], "a displaced write tells which text of which script the file now holds");
  assert.ok(!h.log.some((line) => line.startsWith("stamp:") || line.startsWith("setBaseline:") || line.startsWith("setHome:") || line === "confirmSavedNow"));
});

test("with no file picker the save downloads the file", async () => {
  const h = harness();
  assert.deepEqual(await write(h, "save"), { kind: "saved" });
  assert.ok(h.log.includes("deliver:pilot-script.md:Downloaded pilot-script.md"));
  assert.ok(h.log.includes("confirmSavedNow"));
  assert.deepEqual(h.savedCopies, [[OLD_ID, 4, 7]]);
  const refused = harness({ delivered: false });
  assert.deepEqual(await write(refused, "save"), { kind: "cancelled" });
  assert.deepEqual(refused.savedCopies, [], "a save that reached no file settles nothing");
  assert.ok(!refused.log.some((line) => line.startsWith("stamp:")));
});

test("a cancelled dialog changes nothing", async () => {
  const h = harness({ pick: { kind: "cancelled" } });
  assert.deepEqual(await write(h, "saveAs"), { kind: "cancelled" });
  assert.ok(!h.log.some((line) => line.startsWith("write:") || line.startsWith("stamp:") || line.startsWith("setHome:")));
});

test("a failed write reports it, halts autosave on an automatic save and never moves the home to the picked file", async () => {
  const picked = fileHandle("new.md");
  const h = harness({ pick: { kind: "handle", handle: picked, picked: true }, writeFails: new Error("disk full") });
  const result = await write(h, "saveAs");
  assert.equal(result.kind, "failed");
  assert.deepEqual(h.toasts, ["Could not save — disk full."]);
  assert.ok(!h.log.some((line) => line.startsWith("setHome:")), "the picked file never became the home");
  assert.equal(h.state.home.kind, "none");
  const auto = harness({ home: FILE_HOME, writeFails: new Error("disk full") });
  await write(auto, "auto");
  assert.ok(auto.log.includes("halt:Autosave is paused — the last save failed (disk full). Press Save to try again."));
  const aborted = harness({ home: FILE_HOME, writeFails: Object.assign(new Error("no"), { name: "AbortError" }) });
  assert.deepEqual(await write(aborted, "save"), { kind: "cancelled" });
  assert.deepEqual(aborted.toasts, []);
});

test("the file destination takes Save As and the other file saves wherever the document is", () => {
  const destination = harness().mounted.destination();
  assert.equal(destination.id, "file");
  for (const kind of ["saveAs", "save", "auto", "autosave", "force"]) {
    assert.equal(destination.takes({ kind }, { kind: "file" }), true);
    assert.equal(destination.takes({ kind }, { kind: "none" }), true);
  }
  assert.equal(destination.takes({ kind: "writeback" }, { kind: "none" }), false);
  assert.equal(harness({ home: FILE_HOME }).mounted.destination().autoSaveTarget({ kind: "file" }), "file");
  assert.equal(harness().mounted.destination().autoSaveTarget({ kind: "none" }), null);
});

test("the save ports key destinations, report late saves, pass ownership through and drive the autosave menu", () => {
  const h = harness({ home: FILE_HOME, autosave: false });
  let owns = true;
  const ownership = {
    capture: () => ({ epoch: 1, docId: OLD_ID, destination: h.state.home, destinationGeneration: 0, generation: 0 }) as OperationContext,
    stillOwns: () => owns
  };
  const ports = h.mounted.savePorts(ownership);
  assert.equal(ports.destination(), h.state.home);
  assert.deepEqual(ports.keyOf({ kind: "none" }), ports.keyOf(null));
  assert.deepEqual(ports.keyOf({ kind: "file", handle: { _desktopId: 7 } }), { owner: "desktop:7", name: "handle" });
  const handle = {};
  assert.equal(ports.keyOf({ kind: "file", handle }).owner, handle);
  ports.obsolete({ kind: "save" }, true);
  ports.obsolete({ kind: "save" }, false);
  assert.deepEqual(h.toasts, [obsoleteSaveText("Pilot Script")]);
  const ctx = ownership.capture();
  assert.equal(ports.ownership.capture, ownership.capture);
  assert.equal(ports.ownership.stillOwns(ctx), true);
  owns = false;
  assert.equal(ports.ownership.stillOwns(ctx), false);
  assert.equal(ports.autosave.enabledAtStart(), false);
  ports.autosave.changed("enabled");
  assert.equal(h.menu.attributes["aria-checked"], "true");
  assert.ok(h.menu.classes.has("is-on"));
  h.state.menuOn = false;
  ports.autosave.changed("halt");
  assert.equal(h.menu.attributes["aria-checked"], "true");
  h.mounted.updateAutoSaveMenu();
  assert.equal(h.menu.attributes["aria-checked"], "false");
  assert.ok(!h.menu.classes.has("is-on"));
});

test("an older .html project is saved as Markdown through Save As", async () => {
  const html = { kind: "file", handle: fileHandle("old.html"), format: "html", name: "old.html" } as unknown as Home;
  const h = harness({ home: html, pick: { kind: "cancelled" } });
  assert.deepEqual(await write(h, "save"), { kind: "cancelled" });
  assert.equal(h.toasts[0], "Older .html projects are saved as Markdown from now on — choose where to keep it.");
  assert.ok(h.log.includes("pick"));
  assert.ok(!h.log.includes("mintDocId"));
});

test("disposing the mount releases its ports only while it is the live one", () => {
  const first = harness();
  const second = harness();
  first.mounted.dispose();
  second.mounted.updateAutoSaveMenu();
  assert.equal(second.menu.attributes["aria-checked"], "true");
  second.mounted.dispose();
  assert.throws(() => second.mounted.updateAutoSaveMenu());
});

const drainLines = (h: ReturnType<typeof harness>) => h.log.filter((line) => /^(drain|drained|stopped|end|capture|pick|setHome|restoreHome|write)\b/.test(line))
  .map((line) => line.replace(/^(capture|write):.*/, "$1"));

test("Save As waits for the running bundle copies to finish before it captures the bytes, asks where, or writes", async () => {
  const saveAs = harness({ home: FILE_HOME, writtenOut: true, handover: true, pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  const saving = write(saveAs, "saveAs");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(drainLines(saveAs), ["drain:file"], "nothing is captured, asked or written while copies run");
  assert.equal(saveAs.drains.length, 1);
  saveAs.drains[0]?.(true);
  assert.deepEqual(await saving, { kind: "saved" });
  assert.deepEqual(drainLines(saveAs), ["drain:file", "drained", "capture", "pick", "write", "setHome:file", "end"], "the save window closes once the save is decided");
  const plain = harness({ home: { ...FILE_HOME }, writtenOut: true, handover: true });
  assert.deepEqual(await write(plain, "save"), { kind: "saved" });
  assert.equal(plain.drains.length, 0, "saving in place does not wait");
  const lost = harness({ home: FILE_HOME, writtenOut: true, handover: true, pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  assert.deepEqual(await write(lost, "saveAs", false), { kind: "saved" });
  assert.equal(lost.drains.length, 0, "a job that no longer owns the document does not wait on its copies");
  const idle = harness({ home: FILE_HOME, writtenOut: true, pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  assert.deepEqual(await write(idle, "saveAs"), { kind: "saved" }, "with nothing copying, Save As goes straight on");
});

test("Cancel on the wait abandons the Save As before capture, the dialog or the retarget, and a failed write still closes the save window", async () => {
  const stopped = harness({ home: FILE_HOME, writtenOut: true, handover: true, pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  const saving = write(stopped, "saveAs");
  await new Promise((resolve) => setImmediate(resolve));
  stopped.drains[0]?.(false);
  assert.deepEqual(await saving, { kind: "cancelled" });
  assert.deepEqual(drainLines(stopped), ["drain:file", "stopped", "end"], "nothing is captured, asked, retargeted or written");
  assert.equal(stopped.state.home, FILE_HOME, "the document stays with its file");
  assert.deepEqual(stopped.toasts, []);
  const failing = harness({ home: FILE_HOME, writtenOut: true, handover: true, writeFails: new Error("disk full"), pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  const failed = write(failing, "saveAs");
  await new Promise((resolve) => setImmediate(resolve));
  failing.drains[0]?.(true);
  assert.equal((await failed).kind, "failed");
  assert.deepEqual(drainLines(failing), ["drain:file", "drained", "capture", "pick", "write", "end"],
    "the window stays open until the failed write is decided, and the home never moved");
});
const askLines = (h: ReturnType<typeof harness>) => h.log.filter((line) => /^(ask|capture|pick|setHome|restoreHome|write)\b/.test(line))
  .map((line) => line.replace(/^(capture|write):.*/, "$1"));

test("Save As asks about the script's files after the pick and before the write; Cancel there writes nothing and keeps the old file", async () => {
  const copying = harness({ home: FILE_HOME, writtenOut: true, ask: [], pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  assert.deepEqual(await write(copying, "saveAs"), { kind: "saved" });
  assert.deepEqual(askLines(copying), ["capture", "pick", "ask:copy.splitpage:true", "write", "setHome:file"], "the prompt sees the bytes about to be written");
  const cancelled = harness({ home: FILE_HOME, writtenOut: true, ask: null, pick: { kind: "handle", handle: fileHandle("copy.splitpage"), picked: true } });
  assert.deepEqual(await write(cancelled, "saveAs"), { kind: "cancelled" });
  assert.deepEqual(askLines(cancelled), ["capture", "pick", "ask:copy.splitpage:true"], "nothing is written and the home never moved");
  assert.equal(cancelled.state.home, FILE_HOME, "the document stays with its old file");
  assert.deepEqual(cancelled.toasts, []);
  const plain = harness({ home: { ...FILE_HOME }, writtenOut: true, ask: null });
  assert.deepEqual(await write(plain, "save"), { kind: "saved" }, "a plain save never asks");
  assert.equal(plain.log.some((line) => line.startsWith("ask:")), false);
});

const bundledRow = () => ({ id: "r1", visualText: "Wide", audioText: "One.", status: "todo",
  imageLinks: [{ name: "take.mp4", size: 4, location: { kind: "bundled", name: "take.mp4" } }] });
const TAKE_PATH = "D:\\Episode 12 files\\take.mp4";
const locationIn = (rows: readonly unknown[]) => ((rows[0] as { imageLinks: { location: unknown }[] }).imageLinks[0] as { location: unknown }).location;

test("Don't copy writes the links main gave and the document adopts them with the save, so later saves write the same", async () => {
  const links = [{ name: "take.mp4", path: TAKE_PATH }];
  const h = harness({ home: FILE_HOME, writtenOut: true, ask: links, rows: [bundledRow()], pick: { kind: "handle", handle: fileHandle("copy.md"), picked: true } });
  assert.deepEqual(await write(h, "saveAs"), { kind: "saved" });
  assert.equal(h.built.length, 2, "the bytes are built again with the links before the write");
  assert.deepEqual(locationIn(h.built[0]?.document.rows ?? []), { kind: "bundled", name: "take.mp4" }, "the prompt saw the bundled names");
  assert.deepEqual(locationIn(h.built[1]?.document.rows ?? []), { kind: "path", path: TAKE_PATH }, "the written bytes link the original file");
  assert.deepEqual(locationIn(h.doc.rows), { kind: "path", path: TAKE_PATH }, "the live document links it too");
  assert.ok(h.log.includes("confirmSavedNow"), "the link change is part of the save, so the document is saved, not dirty");
  assert.ok(h.log.findIndex((l) => l.startsWith("write:")) < h.log.indexOf("confirmSavedNow"));
});

test("a failed Don't copy write leaves the document's bundled links as they were", async () => {
  const links = [{ name: "take.mp4", path: TAKE_PATH }];
  const h = harness({ home: FILE_HOME, writtenOut: true, ask: links, rows: [bundledRow()], writeFails: new Error("disk full"),
    pick: { kind: "handle", handle: fileHandle("copy.md"), picked: true } });
  assert.equal((await write(h, "saveAs")).kind, "failed");
  assert.deepEqual(locationIn(h.doc.rows), { kind: "bundled", name: "take.mp4" });
  assert.equal(h.state.home, FILE_HOME);
  assert.deepEqual(h.resets, [], "a failed write keeps the undo history");
  assert.equal(h.state.holding, 0, "and gives undo back");
});

test("undo is held from the capture until a Save As commits, and every Save As that retargets clears the history there", async () => {
  for (const rows of [[bundledRow()], []]) {
    const moving = harness({ home: FILE_HOME, writtenOut: true, ask: [], rows, pick: { kind: "handle", handle: fileHandle("copy.md"), picked: true } });
    assert.deepEqual(await write(moving, "saveAs"), { kind: "saved" });
    assert.deepEqual(moving.heldAt, ["write", "confirm"], "undo waits through the write and the commit");
    assert.deepEqual(moving.resets, ["held"], "the history is cleared once, at the commit, bundled links or not");
    assert.equal(moving.state.holding, 0, "and undo is given back once the save settles");
    assert.equal(moving.toasts.some((t) => /[Uu]ndo/.test(t)), false, "nothing is said about it");
  }
  const cancelled = harness({ home: FILE_HOME, writtenOut: true, ask: null, pick: { kind: "handle", handle: fileHandle("copy.md"), picked: true } });
  assert.deepEqual(await write(cancelled, "saveAs"), { kind: "cancelled" });
  assert.deepEqual(cancelled.resets, [], "a cancelled Save As keeps the history");
  assert.equal(cancelled.state.holding, 0);
  const plain = harness({ home: { ...FILE_HOME }, writtenOut: true, rows: [bundledRow()] });
  await write(plain, "save");
  assert.deepEqual(plain.resets, [], "a plain save keeps the history");
  assert.deepEqual(plain.heldAt, [], "and never holds undo");
  const first = harness({ pick: { kind: "handle", handle: fileHandle("pilot.md"), picked: true } });
  assert.deepEqual(await write(first, "save"), { kind: "saved" });
  assert.deepEqual(first.resets, [], "the first Save of a new script picks a file but keeps its history");
  const download = harness({ home: FILE_HOME, writtenOut: true });
  assert.deepEqual(await write(download, "saveAs"), { kind: "saved" });
  assert.deepEqual(download.resets, [], "a Save As that only downloads a file does not retarget, so it keeps the history");
});
