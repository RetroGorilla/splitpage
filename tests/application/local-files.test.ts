import type { MalformedDesktopReply, DesktopPort } from "../../src/adapters/desktop/desktop-port.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createLocalFilesOwner } from "../../src/application/transitions/local-files.ts";
import { createOperations } from "../../src/application/session/operation.ts";
import { createOpeningTickets } from "../../src/application/transitions/opening-ticket.ts";
import type { LocalFilesOwner, LocalFilesOwnerPorts } from "../../src/application/transitions/local-files-ports.ts";
import type { SaveOutcome } from "../../src/application/save/coordinator.ts";
import { createFileConflicts } from "../../src/application/save/file-conflict.ts";
import type { FileWriteInFlight } from "../../src/application/save/save-state.ts";
import { createDocumentLocation } from "../../src/application/location/document-location.ts";
import { migrateRows } from "../../src/core/migrate.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import { fakeEntry, fakeNotices } from "../features/fakes.ts";
import { MAY_EDIT } from "./plan-views.ts";
import { mountSaveRecovery } from "../../src/features/file-menu/mount.ts";
import { viewHarness } from "../features/view-harness.ts";

function harness() {
  const log: string[] = [];
  const doc = migrateRows({ title: "A script", rows: [] }, fakeMigration().ports);
  const location = createDocumentLocation();
  const file = { name: "script.splitpage", lastModified: 20, size: 40, text: async () => "", arrayBuffer: async () => new ArrayBuffer(0) };
  const notices = fakeNotices();
  const state = { permission: "granted", dirty: false, epoch: 1, changes: 0 };
  const owner: LocalFilesOwner = createLocalFilesOwner();
  const conflicts = createFileConflicts();
  const operations = createOperations({ session: { epoch: () => state.epoch, generation: () => state.changes },
    document: { id: () => doc.docId }, destination: { identity: location.home, generation: () => 0 } });
  const tickets = createOpeningTickets(operations, () => state.changes, () => {}, () => new AbortController());
  const ports: LocalFilesOwnerPorts = {
    opening: { track: work => work(), ...tickets },
    entry: fakeEntry(),
    capability: MAY_EDIT,
    document: { current: () => doc },
    session: { epoch: () => state.epoch, noteAbsorbedDirty: (kind) => { log.push("dirty:" + kind); }, noteReload: () => { log.push("reload"); } },
    transitions: { open: (opening) => {
      log.push("open:" + String(opening.keep) + ":" + String(opening.writtenOut));
      if (opening.destination) location.setHome(opening.destination.kind, opening.destination.fields);
      return { document: doc, forkedFrom: null, kept: Promise.resolve(false) };
    } },
    history: { keep: (label) => { log.push(label); } },
    saving: { confirmSavedNow: () => { log.push("confirm"); } },
    saves: { unsaved: () => state.dirty, changes: () => state.changes },
    writes: { inFlight: () => [], onWritten: () => () => {} },
    timers: { start: () => 0, stop: () => {} },
    settleInput: () => { log.push("settleInput"); return true; },
    conflicts: { current: conflicts.current, close: () => { log.push("closeConflict"); conflicts.close(); } },
    location,
    isOpen: async () => false,
    lastFile: { permitted: () => true, load: async () => { log.push("loadLast"); return file; }, remember: async () => { log.push("remember"); },
      forget: async (handle) => { log.push("forget:" + String(handle.name)); } },
    syncIdentity: () => { log.push("identity"); },
    stamps: { stampRow: () => { log.push("stamp"); } },
    notices: { ...notices.notices, busy: { begin: () => { log.push("beginBusy"); return 1; }, end: () => { log.push("endBusy"); } } },
    resetProductionPanel: () => { log.push("resetPanel"); },
    panels: { close: () => { log.push("closePanel"); } },
    imports: {
      parseProjectFileState: async () => { log.push("parse"); return { state: doc, kind: "splitpage", docIdEmbedded: true }; },
      docxToRows: async () => ({ title: null, rows: [] }), csvToRows: () => [], detectTwoColumnFormat: () => null,
      parseImportRows: () => [], normalizeImportedRows: () => []
    },
    text: { sanitizeHtml: (html) => String(html) },
    preferences: { defaultWpm: () => 150 },
    resumeNeeded: () => { log.push("banner"); },
    desktop: { running: () => false, openFileDialog: async () => null, openDroppedScript: async () => null, routeOpen: async () => null as unknown as MalformedDesktopReply<Awaited<ReturnType<DesktopPort["routeOpen"]>>>, openFailed: () => { log.push("openFailed"); } },
    files: {
      read: async () => { log.push("read"); return file; }, text: (data) => data.text(),
      permission: async (_handle, options) => { assert.deepEqual(options, { mode: "readwrite" }); log.push("permission"); return state.permission; },
      openPicker: null, desktopHandle: () => { throw new Error("unused"); }, checkConflict: async () => ({ ok: true }),
      createWritable: async () => { throw new Error("unused"); }
    },
    chooseFallback: () => { log.push("fallback"); }
  };
  return { owner, ports, log, file, state, doc, location, notices, conflicts };
}

const LATE_ROW = { id: "r-late", visualText: "", audioText: "late", imageRef: null };
const RELOAD_REFUSED = ["Reloading a local file is not available in a shared session.", "warn"];
const READ_PROJECT = ["beginBusy", "parse", "endBusy"];

for (const parsed of [false, true]) test("C8 direct file source refuses before starting " + (parsed ? "parsed adoption" : "parsing or opening metadata"), async () => {
  const h = harness(); let tracked = 0;
  const stop = h.owner.startLocalFiles({ ...h.ports, entry: fakeEntry(() => ({ refused: "buffer-composition" })),
    opening: { ...h.ports.opening, track: work => { tracked++; return work(); } } });
  try {
    const state = migrateRows({ title: "Parsed", rows: [] }, fakeMigration().ports);
    assert.equal(await h.owner.projectFileSource().open({ kind: "file", file: h.file,
      ...(parsed ? { parsed: { state, kind: "splitpage" } } : {}) }), false);
    assert.deepEqual([tracked, h.log, h.notices.shown], [0, [], []]);
  } finally { stop(); }
});

test("C8 a manual resume refused after reading never starts parsing", async () => {
  const h = harness(); let blocked = false;
  const stop = h.owner.startLocalFiles({ ...h.ports, entry: fakeEntry(() => blocked ? { refused: "buffer-composition" } : null),
    files: { ...h.ports.files, read: async handle => { const file = await h.ports.files.read(handle); blocked = true; return file; } } });
  try { await h.owner.resumeFromHandle(null); assert.deepEqual(h.log, ["read"]); assert.deepEqual(h.notices.shown, []); }
  finally { stop(); }
});

test("C8 a resume refused as it starts reads nothing, even if admission would pass by the time the file was in", async () => {
  const h = harness(); let asked = 0;
  const stop = h.owner.startLocalFiles({ ...h.ports, entry: fakeEntry(() => asked++ ? null : { refused: "buffer-composition" }) });
  try {
    await h.owner.tryResumeLastProject();
    assert.deepEqual([h.log, h.notices.shown, h.location.home().kind], [["loadLast", "permission"], [], "none"]);
  } finally { stop(); }
});

for (const imported of [false, true]) test("C8 admission refused after " + (imported ? "import" : "project") + " parsing writes no adoption side effects", async () => {
  const h = harness(); let blocked = false;
  const admission = fakeEntry(() => blocked ? { refused: "buffer-composition" } : null);
  const stop = h.owner.startLocalFiles({ ...h.ports, entry: imported ? { ...admission, replacing: () => null } : admission,
    imports: { ...h.ports.imports, parseProjectFileState: async file => {
      const parsed = await h.ports.imports.parseProjectFileState(file); if (!imported) blocked = true; return imported ? null : parsed;
    }, normalizeImportedRows: () => [{ id: "imported", visualText: "", audioText: "Words", imageRef: null }] },
    files: { ...h.ports.files, text: async () => { blocked = true; return "Words"; } } });
  try {
    await h.owner.projectFileSource().open({ kind: "file", file: imported ? { ...h.file, name: "Import.txt" } : h.file });
    assert.deepEqual(h.log, imported ? [...READ_PROJECT, "beginBusy", "endBusy"] : READ_PROJECT); assert.deepEqual(h.notices.shown, []);
    assert.equal(h.location.home().kind, "none");
  } finally { stop(); }
});

test("rule 74: automatic resume while shared reads no stored handle and shows no startup prompt", async () => {
  const h = harness(), stop = h.owner.startLocalFiles({ ...h.ports, lastFile: { ...h.ports.lastFile, permitted: () => false } });
  try { await h.owner.tryResumeLastProject(); assert.deepEqual(h.log, []); assert.deepEqual(h.notices.shown, []); }
  finally { stop(); }
});

test("automatic resume does not displace a project whose pictures are being checked", async (t) => {
  const h = harness();
  const storedRead = Promise.withResolvers<undefined>(), storedBytes = Promise.withResolvers<typeof h.file>();
  const checking = Promise.withResolvers<undefined>(), finishChecking = Promise.withResolvers<undefined>();
  const chosen = { ...h.file, name: "chosen.splitpage" };
  t.after(h.owner.startLocalFiles({ ...h.ports,
    files: { ...h.ports.files, read: () => { storedRead.resolve(undefined); return storedBytes.promise; } },
    imports: { ...h.ports.imports, parseProjectFileState: async (file, _handle, _reading, afterRead) => {
      const turn = await afterRead?.();
      if (file === chosen) { checking.resolve(undefined); await finishChecking.promise; }
      return turn && !turn.signal.aborted ? { state: h.doc, kind: "splitpage", docIdEmbedded: true } : { error: "cancelled" };
    } }
  }));
  const resumed = h.owner.tryResumeLastProject();
  await storedRead.promise;
  const opened = h.owner.projectFileSource().open({ kind: "file", file: chosen });
  await checking.promise;
  storedBytes.resolve(h.file);
  try {
    await resumed;
    assert.equal(h.location.home().kind, "none");
  } finally { finishChecking.resolve(undefined); }
  assert.equal(await opened, true);
  assert.equal(h.location.fileHome()?.name, chosen.name);
});

for (const stage of ["load", "permission", "read", "project", "import"] as const) {
  test(`rule 74: automatic resume becoming shared during ${stage} never adopts or changes history`, async () => {
    const h = harness(); let permitted = true;
    const ports: LocalFilesOwnerPorts = { ...h.ports,
      lastFile: { ...h.ports.lastFile, permitted: () => permitted, load: async () => { const handle = await h.ports.lastFile.load(); if (stage === "load") permitted = false; return handle; } },
      files: { ...h.ports.files,
        permission: async (handle, options) => { const result = await h.ports.files.permission(handle, options); if (stage === "permission") permitted = false; return result; },
        read: async handle => { const result = await h.ports.files.read(handle); if (stage === "read") permitted = false; return stage === "import" ? { ...h.file, name: "script.txt" } : result; },
        text: async () => { permitted = false; return "Imported"; }
      },
      imports: { ...h.ports.imports, parseProjectFileState: async file => { const result = await h.ports.imports.parseProjectFileState(file); if (stage === "project") permitted = false; return stage === "import" ? null : result; } }
    };
    const stop = h.owner.startLocalFiles(ports);
    try {
      await h.owner.tryResumeLastProject();
      const expected = ["loadLast", ...(stage === "load" ? [] : ["permission"]), ...(["read", "project", "import"].includes(stage) ? ["read"] : []),
        ...(["project", "import"].includes(stage) ? READ_PROJECT : []), ...(stage === "import" ? ["beginBusy", "endBusy"] : [])];
      assert.deepEqual(h.log, expected);
      assert.deepEqual(h.notices.shown, []);
    } finally { stop(); }
  });
}

const RELOAD_STAGES = {
  "read": {
    refused: ["read"],
    kept: ["read", ...READ_PROJECT, "settleInput", "closePanel", "resetPanel", "open:Before opening import.txt:true", "confirm", "remember", "closeConflict"],
    said: ["Opened A script — 0 beats", "ok"]
  },
  "parse": {
    refused: ["read", ...READ_PROJECT],
    kept: ["read", ...READ_PROJECT, "settleInput", "closePanel", "resetPanel", "open:Before opening import.txt:true", "confirm", "remember", "closeConflict"],
    said: ["Opened A script — 0 beats", "ok"]
  },
  "fallback text": {
    refused: ["read", ...READ_PROJECT, "beginBusy", "text", "endBusy"],
    kept: ["read", ...READ_PROJECT, "beginBusy", "text", "endBusy", "settleInput", "stamp", "resetPanel", "open:Before opening import.txt:false", "dirty:adopt", "closePanel", "identity", "closeConflict"],
    said: ["Opened import.txt — 1 beat — as a new document", "ok"]
  },
  "docx": {
    refused: ["read", "beginBusy", "docx", "endBusy"],
    kept: ["read", "beginBusy", "docx", "endBusy", "settleInput", "stamp", "Before reloading import.docx from disk", "reload", "dirty:reload", "closePanel", "identity", "closeConflict"],
    said: ["Reloaded import.docx — 1 beat", "ok"]
  },
  "text": {
    refused: ["read", "beginBusy", "text", "endBusy"],
    kept: ["read", "beginBusy", "text", "endBusy", "settleInput", "stamp", "Before reloading import.txt from disk", "reload", "dirty:reload", "closePanel", "identity", "closeConflict"],
    said: ["Reloaded import.txt — 1 beat", "ok"]
  }
} as const;

for (const stage of ["read", "parse", "text", "docx", "fallback text"] as const) {
  for (const replacement of ["shared", "standalone"] as const) test("a reload whose session becomes " + replacement + " during " + stage + (replacement === "shared" ? " adopts nothing from the completed local read" : " lands as before"), async t => {
    const h = harness();
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    let allowed = true;
    const held = async () => { entered.resolve(undefined); await gate.promise; };
    const file = { ...h.file, name: stage === "docx" ? "import.docx" : "import.txt" };
    const project = stage === "read" || stage === "parse" || stage === "fallback text";
    let ports: LocalFilesOwnerPorts = {
      ...h.ports,
      imports: { ...h.ports.imports, normalizeImportedRows: () => [{ ...LATE_ROW }] },
      capability: { reload: () => allowed ? { allowed: true } : { allowed: false, reason: "Reloading a local file is not available in a shared session." } },
      files: { ...h.ports.files,
        read: async () => { h.log.push("read"); if (stage === "read") await held(); return file; },
        text: async () => { h.log.push("text"); await held(); return "late local contents"; }
      }
    };
    if (stage === "parse") {
      ports = { ...ports, imports: { ...ports.imports, parseProjectFileState: async () => {
        h.log.push("parse"); await held(); return { state: h.doc, kind: "splitpage", docIdEmbedded: true };
      } } };
    } else if (stage === "fallback text") {
      ports = { ...ports, imports: { ...ports.imports, parseProjectFileState: async () => { h.log.push("parse"); return null; } } };
    } else if (stage === "docx") {
      ports = { ...ports, imports: { ...ports.imports, docxToRows: async () => {
        h.log.push("docx"); await held(); return { title: "late", rows: [{ ...LATE_ROW }] };
      } } };
    }
    h.location.setHome(project ? "file" : "import", { name: file.name, handle: {}, format: stage === "docx" ? "docx" : "txt" });
    h.conflicts.show({ kind: project ? "project" : "import", fileName: file.name, current: null });
    t.after(h.owner.startLocalFiles(ports));
    const pending = project ? h.owner.reloadProjectFromDisk() : h.owner.reloadFileFromDisk();
    await entered.promise;
    allowed = replacement === "standalone";
    gate.resolve(undefined);
    await pending;
    assert.deepEqual(h.log, RELOAD_STAGES[stage][replacement === "shared" ? "refused" : "kept"]);
    assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]), [replacement === "shared" ? RELOAD_REFUSED : RELOAD_STAGES[stage].said]);
  });
}

for (const stage of ["parse", "last handle", "permission", "read", "dialog", "route", "picker", "text", "docx", "reload import", "reload project"]) {
  test("opening stopped during " + stage + " cannot affect a replacement owner", async () => {
    const h = harness();
    const replacement = harness();
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<unknown>();
    const handleGate = Promise.withResolvers<Awaited<ReturnType<LocalFilesOwnerPorts["lastFile"]["load"]>>>();
    const hold = () => { entered.resolve(undefined); return gate.promise; };
    let ports = h.ports;
    let finish: unknown = h.file;
    let open: () => Promise<unknown> = () => h.owner.resumeFromHandle({});
    if (stage === "parse") {
      ports = { ...ports, imports: { ...ports.imports, parseProjectFileState: async () => { await hold(); return { state: h.doc, kind: "splitpage", docIdEmbedded: true }; } } };
      finish = { state: h.doc, kind: "splitpage" };
      open = async () => { await h.owner.projectFileSource().open({ kind: "file", file: h.file, handle: {} }); };
    } else if (stage === "last handle" || stage === "permission") {
      ports = stage === "last handle"
        ? { ...ports, lastFile: { ...ports.lastFile, load: () => { entered.resolve(undefined); return handleGate.promise; } } }
        : { ...ports, files: { ...ports.files, permission: async () => String(await hold()) } };
      finish = stage === "permission" ? "prompt" : {};
      open = () => h.owner.tryResumeLastProject();
    } else if (stage === "dialog" || stage === "route") {
      ports = { ...ports, desktop: { running: () => true, openFileDialog: stage === "dialog" ? hold as () => Promise<MalformedDesktopReply<Awaited<ReturnType<DesktopPort["openFileDialog"]>>>> : async () => ({ id: 1 } as unknown as MalformedDesktopReply<Awaited<ReturnType<DesktopPort["openFileDialog"]>>>), routeOpen: stage === "route" ? hold as () => Promise<MalformedDesktopReply<Awaited<ReturnType<DesktopPort["routeOpen"]>>>> : async () => ({ where: "this-tab" }), openFailed: ports.desktop.openFailed, openDroppedScript: ports.desktop.openDroppedScript } };
      finish = stage === "dialog" ? { id: 1 } : { where: "this-tab" };
      open = () => h.owner.openLocalFile();
    } else if (stage === "picker") {
      ports = { ...ports, files: { ...ports.files, openPicker: async () => { await hold(); return []; } } };
      open = () => h.owner.openLocalFile();
    } else if (stage === "text" || stage === "docx") {
      const file = { ...h.file, name: "import." + (stage === "text" ? "txt" : "docx") };
      ports = { ...ports, imports: { ...ports.imports, parseProjectFileState: async () => null, docxToRows: stage === "docx" ? async () => { await hold(); return { title: "late", rows: [] }; } : ports.imports.docxToRows }, files: { ...ports.files, text: async () => String(await hold()) } };
      finish = stage === "text" ? "late import" : { title: "late", rows: [] };
      open = async () => { await h.owner.projectFileSource().open({ kind: "file", file }); };
    } else {
      ports = { ...ports, files: { ...ports.files, read: async () => { await hold(); return h.file; } } };
      if (stage === "reload import") {
        h.location.setHome("import", { name: "import.txt", handle: {}, format: "txt" });
        open = () => h.owner.reloadFileFromDisk();
      } else if (stage === "reload project") {
        h.location.setHome("file", { name: h.file.name, handle: {}, format: "splitpage" });
        open = () => h.owner.reloadProjectFromDisk();
      }
    }
    const stop = h.owner.startLocalFiles(ports);
    const pending = open();
    await entered.promise;
    stop();
    const stopReplacement = h.owner.startLocalFiles(replacement.ports);
    const before = [...h.log];
    if (stage === "last handle") handleGate.resolve({});
    else gate.resolve(finish);
    await pending;
    assert.deepEqual(h.log, before);
    assert.deepEqual(replacement.log, []);
    stopReplacement();
  });
}

test("a desktop file that cannot be read after a this-tab answer reports that the page opened nothing", async () => {
  const h = harness();
  const stop = h.owner.startLocalFiles({ ...h.ports,
    desktop: { ...h.ports.desktop, running: () => true,
      openFileDialog: async () => ({ id: "f1", name: "script.splitpage" } as unknown as MalformedDesktopReply<Awaited<ReturnType<DesktopPort["openFileDialog"]>>>),
      routeOpen: async () => { h.log.push("route"); return { where: "this-tab" }; },
      openFailed: () => { h.log.push("openFailed"); } },
    files: { ...h.ports.files, desktopHandle: () => ({ name: h.file.name, getFile: async () => h.file, queryPermission: async () => "granted", requestPermission: async () => "granted" }), read: async () => { h.log.push("read"); throw new Error("EBUSY: resource busy or locked"); } } });
  try {
    await h.owner.openLocalFile();
    assert.deepEqual(h.log, ["route", "read", "openFailed"]);
    assert.deepEqual(h.notices.shown.map((n) => [n.message, n.kind]), [["Could not read script.splitpage.", "error"]]);
  } finally { stop(); }
});

const OPEN_OUTCOMES = {
  "refused project": "a project file the page refuses",
  "refused import": "an import with no beats",
  "failed open": "a project file whose open throws",
  "opened project": "a project file that opens",
  "opened import": "an import that opens"
} as const;
for (const [outcome, said] of Object.entries(OPEN_OUTCOMES)) {
  const opened = outcome.startsWith("opened");
  test("after a this-tab answer, " + said + (opened ? " keeps its file claimed" : " reports that the page opened nothing"), async () => {
    const h = harness();
    const name = outcome.endsWith("import") ? "notes.txt" : "script.splitpage";
    const project = { state: h.doc, kind: "splitpage", docIdEmbedded: true } as const;
    const stop = h.owner.startLocalFiles({ ...h.ports,
      imports: { ...h.ports.imports,
        parseProjectFileState: async () => outcome === "refused project" ? { error: "not-splitpage" } : name === "notes.txt" ? null : project,
        normalizeImportedRows: () => outcome === "opened import" ? [{ id: "r", visualText: "", audioText: "Words", imageRef: null }] : [] },
      transitions: { open: (opening) => {
        if (outcome === "failed open") throw new Error("open failed");
        return h.ports.transitions.open(opening);
      } },
      desktop: { ...h.ports.desktop, running: () => true,
        openFileDialog: async () => ({ id: "f1", name } as unknown as MalformedDesktopReply<Awaited<ReturnType<DesktopPort["openFileDialog"]>>>),
        routeOpen: async () => { h.log.push("route"); return { where: "this-tab" }; },
        openFailed: () => { h.log.push("openFailed"); } },
      files: { ...h.ports.files, text: async () => "Words",
        desktopHandle: () => ({ name, getFile: async () => h.file, queryPermission: async () => "granted", requestPermission: async () => "granted" }),
        read: async () => { h.log.push("read"); return { ...h.file, name }; } } });
    try {
      const opening = h.owner.openLocalFile();
      if (outcome === "failed open") await assert.rejects(opening, /open failed/);
      else await opening;
      const reported = h.log.filter(line => line === "route" || line === "read" || line === "openFailed");
      assert.deepEqual(reported, opened ? ["route", "read"] : ["route", "read", "openFailed"]);
    } finally { stop(); }
  });
}

test("opening a damaged Word file reports the damage without replacing the script", async t => {
  const h = harness();
  t.after(h.owner.startLocalFiles({ ...h.ports,
    transitions: { open: () => assert.fail("the damaged document must not be adopted") },
    imports: { ...h.ports.imports, parseProjectFileState: async () => null,
      docxToRows: async () => { throw new Error("damaged-zip-entry"); } }
  }));
  await h.owner.projectFileSource().open({ kind: "file", file: { ...h.file, name: "Notes.docx" } });
  assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]), [
    ["This Word file appears damaged. Try another copy.", "error"]
  ]);
});

for (const name of ["Notes.txt", "Notes.md", "Notes.docx", "Notes.csv"]) test(name + " opened as a new document is timed at the reading speed set for new scripts", async () => {
  const h = harness(), opened: unknown[] = [];
  const row = { id: "r", visualText: "", audioText: "Words", imageRef: null };
  const stop = h.owner.startLocalFiles({ ...h.ports,
    preferences: { defaultWpm: () => 200 },
    transitions: { open: (opening) => { opened.push(opening.from); return h.ports.transitions.open(opening); } },
    imports: { ...h.ports.imports, parseProjectFileState: async () => null, normalizeImportedRows: () => [{ ...row }],
      csvToRows: () => [{ ...row }], docxToRows: async () => ({ title: null, rows: [{ ...row }] }) },
    files: { ...h.ports.files, text: async () => "Words" } });
  try {
    await h.owner.projectFileSource().open({ kind: "file", file: { ...h.file, name } });
    assert.equal(opened.length, 1);
    assert.equal((opened[0] as { raw: { wordsPerMinute?: number } }).raw.wordsPerMinute, 200);
  } finally { stop(); }
});

test("a project file keeps the reading speed it stores", async () => {
  const h = harness(), opened: unknown[] = [];
  const stored = migrateRows({ title: "Stored", rows: [], wordsPerMinute: 170 }, fakeMigration().ports);
  const stop = h.owner.startLocalFiles({ ...h.ports,
    preferences: { defaultWpm: () => 200 },
    transitions: { open: (opening) => { opened.push(opening.from); return h.ports.transitions.open(opening); } },
    imports: { ...h.ports.imports, parseProjectFileState: async () => ({ state: stored, kind: "md", docIdEmbedded: true }) } });
  try {
    await h.owner.projectFileSource().open({ kind: "file", file: { ...h.file, name: "Stored.md" } });
    assert.equal(opened.length, 1);
    assert.equal((opened[0] as { document: { wordsPerMinute: number } }).document.wordsPerMinute, 170);
  } finally { stop(); }
});

test("reloading an imported file from disk leaves the open script's reading speed alone", async () => {
  const h = harness(), reloaded: unknown[] = [];
  const handle = { name: "Notes.txt" };
  h.location.setHome("import", { name: "Notes.txt", handle, format: "txt", dirty: false, lastModified: null });
  const stop = h.owner.startLocalFiles({ ...h.ports,
    preferences: { defaultWpm: () => 200 },
    session: { ...h.ports.session, noteReload: (content) => { reloaded.push(content); } },
    imports: { ...h.ports.imports, parseProjectFileState: async () => null,
      normalizeImportedRows: () => [{ id: "r", visualText: "", audioText: "Words", imageRef: null }] },
    files: { ...h.ports.files, read: async () => ({ ...h.file, name: "Notes.txt" }), text: async () => "Words" } });
  try {
    await h.owner.reloadFileFromDisk();
    assert.equal(reloaded.length, 1);
    assert.equal("wordsPerMinute" in (reloaded[0] as object), false);
  } finally { stop(); }
});

test("local files refuse before startup and after teardown, including retained sources", async () => {
  const h = harness();
  assert.throws(() => h.owner.openLocalFile(), /not started yet/);
  const stop = h.owner.startLocalFiles(h.ports);
  assert.throws(() => h.owner.startLocalFiles(h.ports), /already started/);
  const source = h.owner.projectFileSource();
  stop();
  assert.throws(() => h.owner.reloadFileFromDisk(), /not started yet/);
  assert.throws(() => source.open({ kind: "file", file: h.file }), /not started yet/);
});

test("resume loads and asks permission before reading, adopts before confirming and remembering", async () => {
  const h = harness();
  const stop = h.owner.startLocalFiles(h.ports);
  await h.owner.tryResumeLastProject();
  assert.deepEqual(h.log, ["loadLast", "permission", "read", ...READ_PROJECT, "settleInput", "closePanel", "resetPanel", "open:undefined:true", "confirm", "remember"]);
  h.log.length = 0;
  h.state.permission = "prompt";
  await h.owner.tryResumeLastProject();
  assert.deepEqual(h.log, ["loadLast", "permission", "banner"]);
  stop();
});

function failure(name: string) {
  const error = new Error(name);
  error.name = name;
  return error;
}

const READ_FAILURES = [
  { name: "NotFoundError", forgotten: true },
  { name: "NotReadableError", forgotten: false },
  { name: "NotAllowedError", forgotten: false }
] as const;

for (const { name, forgotten } of READ_FAILURES) {
  test("Resume on the banner when the last project fails with " + name + " tells the user and " + (forgotten ? "forgets" : "keeps") + " the stored handle", async () => {
    const h = harness();
    const stop = h.owner.startLocalFiles({ ...h.ports, files: { ...h.ports.files, read: async () => { h.log.push("read"); throw failure(name); } } });
    const view = viewHarness();
    const handle = { name: "Pilot.splitpage", requestPermission: async () => "granted" };
    let pending: typeof handle | null = handle;
    const toasts: unknown[][] = [];
    const mounted = mountSaveRecovery({ window: view.window, ports: {
      entry: fakeEntry(),
      opening: { track: work => work() },
      hideResumeBanner: () => { h.log.push("hide banner"); pending = null; },
      resumeFromHandle: (picked, permitted) => h.owner.resumeFromHandle(picked, permitted),
      showToast: (...args) => { toasts.push(args); },
      saveDoc: () => {}, exportAs: () => {},
      pendingHandle: () => pending,
      capture: view.capture
    } });
    try {
      view.fire(view.el("resume-continue"), "click");
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(h.log, ["read", ...(forgotten ? ["forget:Pilot.splitpage"] : [])]);
      assert.equal(pending, handle);
      assert.deepEqual(toasts, [["Could not reopen that file.", "error"]]);
      assert.deepEqual(h.notices.shown, []);
    } finally { mounted.dispose(); stop(); view.window.close(); }
  });

  test("automatic resume when the last project fails with " + name + " warns once and " + (forgotten ? "forgets" : "keeps") + " the stored handle", async () => {
    const h = harness();
    const stop = h.owner.startLocalFiles({ ...h.ports, files: { ...h.ports.files, read: async () => { h.log.push("read"); throw failure(name); } } });
    try {
      await h.owner.tryResumeLastProject();
      assert.deepEqual(h.log, ["loadLast", "permission", "read", ...(forgotten ? ["forget:script.splitpage"] : [])]);
      assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]), [["Could not reopen script.splitpage.", "warn"]]);
    } finally { stop(); }
  });
}

test("automatic resume that becomes shared while the read fails neither forgets the handle nor warns", async () => {
  const h = harness(); let permitted = true;
  const stop = h.owner.startLocalFiles({ ...h.ports, lastFile: { ...h.ports.lastFile, permitted: () => permitted },
    files: { ...h.ports.files, read: async () => { h.log.push("read"); permitted = false; throw failure("NotFoundError"); } } });
  try {
    await h.owner.tryResumeLastProject();
    assert.deepEqual(h.log, ["loadLast", "permission", "read"]);
    assert.deepEqual(h.notices.shown, []);
  } finally { stop(); }
});

const PICKED = { name: "Pilot.csv", getFile: async () => { throw new Error("unused"); }, queryPermission: async () => "granted", requestPermission: async () => "granted" };

test("Open on a picked file that cannot be read says so, keeps the current script and never uses the fallback picker", async () => {
  const h = harness();
  const stop = h.owner.startLocalFiles({ ...h.ports, files: { ...h.ports.files,
    openPicker: async () => { h.log.push("picker"); return [PICKED]; },
    read: async () => { h.log.push("read"); throw failure("NotReadableError"); } } });
  try {
    await h.owner.openLocalFile();
    assert.deepEqual(h.log, ["picker", "read"]);
    assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]), [["Could not read Pilot.csv.", "error"]]);
    assert.equal(h.location.home().kind, "none");
  } finally { stop(); }
});

test("Open on a picked file whose opening fails says so and never uses the fallback picker", async () => {
  const h = harness();
  const stop = h.owner.startLocalFiles({ ...h.ports,
    imports: { ...h.ports.imports, parseProjectFileState: async () => { h.log.push("parse"); throw failure("TypeError"); } },
    files: { ...h.ports.files, openPicker: async () => [PICKED] } });
  try {
    await h.owner.openLocalFile();
    assert.deepEqual(h.log, ["read", ...READ_PROJECT]);
    assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]), [["Could not read Pilot.csv.", "error"]]);
  } finally { stop(); }
});

for (const { name, fallback } of [{ name: "TypeError", fallback: true }, { name: "SecurityError", fallback: true }, { name: "AbortError", fallback: false }]) {
  test("Open when the picker itself fails with " + name + (fallback ? " uses the fallback picker" : " does nothing"), async () => {
    const h = harness();
    const stop = h.owner.startLocalFiles({ ...h.ports, files: { ...h.ports.files, openPicker: async () => { throw failure(name); } } });
    try {
      await h.owner.openLocalFile();
      assert.deepEqual(h.log, fallback ? ["fallback"] : []);
      assert.deepEqual(h.notices.shown, []);
    } finally { stop(); }
  });
}

function savingHarness() {
  const h = harness();
  const saves = [Promise.withResolvers<SaveOutcome>(), Promise.withResolvers<SaveOutcome>()];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let next = 0, started = 0;
  const begin = (at: number) => {
    const write: FileWriteInFlight = { writes: async (handle) => handle === PICKED, committed: () => true, ofLiveScript: () => true, settled: (saves[at] as (typeof saves)[number]).promise };
    running = write;
  };
  let running: FileWriteInFlight | null = null;
  const ports: LocalFilesOwnerPorts = { ...h.ports,
    writes: { ...h.ports.writes, inFlight: () => running ? [running] : [] },
    timers: { start: (run, ms) => { started++; timers.set(++next, { run, ms }); return next; }, stop: (timer) => { timers.delete(timer as number); } } };
  begin(0);
  return { ...h, ports, timers, begin, started: () => started,
    finish: (at: number, outcome: SaveOutcome, follow = false) => { if (follow) begin(at + 1); else running = null; saves[at]?.resolve(outcome); } };
}

const SAVE_LANDED: SaveOutcome = { kind: "saved", acknowledged: true };
const settledTurns = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

test("an opening that waits for a save shows one busy bar and one limit of 15 seconds, also when a second save follows", async () => {
  const h = savingHarness();
  const stop = h.owner.startLocalFiles(h.ports);
  try {
    const opening = Promise.resolve(h.owner.projectFileSource().open({ kind: "file", file: h.file, handle: PICKED }));
    await settledTurns();
    assert.deepEqual([...h.timers.values()].map((timer) => timer.ms), [15000]);
    h.finish(0, SAVE_LANDED, true);
    await settledTurns();
    assert.deepEqual([h.started(), h.timers.size, h.log.includes("parse")], [1, 1, false], "the second save is waited for within the same limit");
    h.finish(1, SAVE_LANDED);
    assert.equal(await opening, true);
    assert.equal(h.timers.size, 0);
    assert.deepEqual(h.log.filter((entry) => ["beginBusy", "endBusy", "read", "parse"].includes(entry)), ["beginBusy", "endBusy", "read", ...READ_PROJECT]);
  } finally { stop(); }
});

test("stopping the owner while an opening waits for a save ends the wait, its timer and its busy bar, and opens nothing", async () => {
  const h = savingHarness();
  const stop = h.owner.startLocalFiles(h.ports);
  const opening = Promise.resolve(h.owner.projectFileSource().open({ kind: "file", file: h.file, handle: PICKED }));
  await settledTurns();
  stop();
  assert.equal(await opening, false);
  assert.equal(h.timers.size, 0);
  h.finish(0, SAVE_LANDED);
  await settledTurns();
  assert.deepEqual(h.log.filter((entry) => entry !== "settleInput"), ["beginBusy", "endBusy"]);
  assert.deepEqual(h.notices.shown, []);
});

for (const [when, stage] of [["read", "read"], ["parsed", "parse"]] as const) {
  test("text typed while the file is being " + when + " after the wait keeps the script on screen", async () => {
    const h = savingHarness();
    const typed = () => { h.state.changes++; };
    const stop = h.owner.startLocalFiles({ ...h.ports,
      files: { ...h.ports.files, read: async () => { if (stage === "read") typed(); return h.file; } },
      imports: { ...h.ports.imports, parseProjectFileState: async () => { if (stage === "parse") typed(); return { state: h.doc, kind: "splitpage", docIdEmbedded: true }; } } });
    try {
      const opening = Promise.resolve(h.owner.projectFileSource().open({ kind: "file", file: h.file, handle: PICKED }));
      await settledTurns();
      h.finish(0, SAVE_LANDED);
      assert.equal(await opening, false);
      assert.equal(h.log.some((entry) => entry.startsWith("open:")), false);
      assert.deepEqual(h.notices.shown.map(({ message, kind }) => [message, kind]),
        [["Pilot.csv was not opened again — the script on screen changed while it was being saved.", "warn"]]);
    } finally { stop(); }
  });
}

for (const elsewhere of [false, true]) {
  test("openings of one file that wait for the same save open it once, and " + (elsewhere ? "say so when another script came first" : "the others end without a word"), async () => {
    const h = savingHarness();
    const stop = h.owner.startLocalFiles({ ...h.ports,
      writes: { ...h.ports.writes, inFlight: () => h.ports.writes.inFlight().map((write) => ({ ...write, writes: async () => true })) },
      transitions: { open: (opening) => { h.state.epoch++; return h.ports.transitions.open(opening); } } });
    try {
      const openings = [0, 1, 2].map(() => Promise.resolve(h.owner.projectFileSource()
        .open({ kind: "file", file: h.file, handle: { ...PICKED }, options: { silent: true } })));
      await settledTurns();
      if (elsewhere) { h.state.epoch++; h.location.setHome("none"); }
      h.finish(0, SAVE_LANDED);
      assert.deepEqual(await Promise.all(openings), [!elsewhere, false, false]);
      assert.deepEqual(h.notices.shown.map(({ message }) => message), elsewhere
        ? Array.from({ length: 3 }, () => "Pilot.csv was not opened again — the script on screen changed while it was being saved.") : []);
    } finally { stop(); }
  });
}

test("a parsed project opens synchronously; reload closes the conflict after adoption", async () => {
  const h = harness();
  const stop = h.owner.startLocalFiles(h.ports);
  const answer = h.owner.projectFileSource().open({ kind: "file", file: h.file, handle: {}, parsed: { state: h.doc, kind: "splitpage" } });
  assert.equal(answer, true);
  assert.deepEqual(h.log, ["closePanel", "resetPanel", "open:Before opening script.splitpage:true", "confirm", "remember"]);
  h.log.length = 0;
  h.conflicts.show({ kind: "project", fileName: h.file.name, current: null });
  await h.owner.reloadProjectFromDisk();
  assert.deepEqual(h.log, ["read", ...READ_PROJECT, "settleInput", "closePanel", "resetPanel", "open:Before opening script.splitpage:true", "confirm", "remember", "closeConflict"]);
  stop();
});
