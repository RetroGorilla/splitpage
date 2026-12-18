import "../../src/test/_dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { startDocumentGuard } from "../../src/application/identity/document-guard.ts";
import { createSessionCapabilities } from "../../src/application/session/capabilities.ts";
import type { SessionChange } from "../../src/application/session/change-set.ts";
import type { Replay, Stamp } from "../../src/application/session/document-session.ts";
import { createProjectedStandaloneSession, createSharedSession } from "../../src/application/session/shared-session.ts";
import type { SharedDocumentSession } from "../../src/application/session/shared-session.ts";
import type { CapabilityPort, StandaloneCapabilityName } from "../../src/application/session/ports.ts";
import { enterSharedDocument, migrateRows } from "../../src/core/migrate.ts";
import { readOperation } from "../../src/core/collab/read-operation.ts";
import {
  adoptProjectedStandalone, adoptReplacement, adoptShared, currentCapabilities, currentDocument, heldDocument, liveSession, onBeatsRemoving,
  onDocumentReplaced, onSessionChange, projectedSession, runCommand, saveDocumentLifetime, sharedPeerProjection, sharedRecoverySession,
  sharedSession, standaloneSession, startSessionBridge
} from "../../src/bootstrap/wiring/session-owner.ts";
import type { OwnerSwap, SessionReplayRunner, SharedOwnerPorts } from "../../src/bootstrap/wiring/session-owner.ts";
import {
  bindNativeWriterPaint, changeSharedTag, completeSharedBeat, enterSharedSession, hasNativeWriterPreview, installNativeBackend, leaveSharedSession,
  nativeEditorActive, nativeEditorFind, nativeEditorRecords, nativeOfflineReview, nativePresenceCarets, tagNativeVisual
} from "../../src/bootstrap/wiring/shared-session.ts";
import type { SharedEditorBackend, SharedSwitchPorts } from "../../src/bootstrap/wiring/shared-session.ts";
import { nativePublication } from "../../src/bootstrap/wiring/native-shared-session.ts";
import { routeUndoReplays, startUndo, undoPorts, undoSessionPort } from "../../src/bootstrap/wiring/undo.ts";
import { sharedCommandGuard, sharedCommandRefusalNotice } from "../../src/bootstrap/wiring/ports/shared-command-notices.ts";
import type { NativeEditorRecords } from "../../src/bootstrap/wiring/native-shared-records.ts";
import type { FindNativeAccess } from "../../src/features/find/ports.ts";
import { fakeMigration } from "../core/migrate-ports.ts";
import { fakeClock } from "../application/session-fakes.ts";
import type { FakeClock } from "../application/session-fakes.ts";
import { fakeReplica, sharedCommand } from "../application/session/shared-session-support.ts";
import type { FakeReplica } from "../application/session/shared-session-support.ts";

const STANDALONE_NAMES: readonly StandaloneCapabilityName[] = [
  "saveDestinations", "autosave", "merge", "reload", "stash", "drafts", "history", "folders", "bundles", "moves"
];
const LEGACY = "legacy session only: ";
const SHARED_ONLY = "standalone only while the session is shared: ";
const LENGTH = readOperation({ kind: "scalar", id: "o1", by: "A", target: { scope: "beat", record: "R1" }, field: "lengthSeconds", value: 7 });

function projection(title: string, rows: readonly string[] = ["R1"]): Record<string, unknown> {
  return {
    schema: 2, title, docId: "d1", rev: 0,
    rows: rows.map(id => ({ id, status: "todo", audioText: id.toLowerCase() })),
    sections: [{ id: "H1", name: " One ", firstSceneId: rows[0] }],
    comments: [], people: [], productionTags: [], brollShots: []
  };
}

function capabilities(mode: "standalone" | "shared"): CapabilityPort {
  const can = () => ({ allowed: true as const });
  return createSessionCapabilities(mode, { edit: can, comment: can });
}

interface Bridge {
  readonly effects: string[];
  readonly refreshed: string[][];
  readonly heard: SessionChange["kind"][];
  readonly replaced: () => number;
  readonly route: () => { run: SessionReplayRunner; amend: SessionReplayRunner };
  readonly migration: ReturnType<typeof fakeMigration>;
  readonly stop: () => void;
}

function start(): Bridge {
  const migration = fakeMigration();
  const effects: string[] = [], refreshed: string[][] = [], heard: Bridge["heard"] = [];
  let replaced = 0;
  let route: { run: SessionReplayRunner; amend: SessionReplayRunner } | null = null;
  const stopGuard = startDocumentGuard(false, () => {});
  const stopSession = startSessionBridge({
    entry: raw => migrateRows(raw, migration.ports),
    undo: {
      adapter: { adopt: () => {}, record: () => {}, absorbDisk: () => {}, absorbReload: () => {} },
      route: (run, _stamps, amend) => { route = { run, amend }; return () => { route = null; }; }
    },
    effects: {
      dirty: change => { effects.push("dirty:" + change.generation); },
      draft: change => { effects.push("draft:" + change.generation); },
      save: change => { effects.push("save:" + change.generation); },
      refresh: jobs => { refreshed.push([...jobs].sort()); }
    },
    capability: capabilities("standalone"),
    editor: { name: () => "Ada" },
    records: () => null,
    attribution: { attribute: () => null },
    report: error => { throw error; },
    timers: fakeClock()
  });
  const stopHeard = onSessionChange(change => { heard.push(change.kind); });
  const stopReplaced = onDocumentReplaced(() => { replaced++; });
  standaloneSession().adopt(projection("Local"));
  effects.length = 0;
  return {
    effects, refreshed, heard, migration,
    replaced: () => replaced,
    route: () => { if (!route) throw new Error("no route"); return route; },
    stop: () => { try { stopReplaced(); stopHeard(); stopSession(); } finally { stopGuard(); } }
  };
}

interface Projected {
  readonly replica: FakeReplica;
  readonly clock: FakeClock;
  readonly given: () => SharedOwnerPorts;
  readonly owner: () => SharedDocumentSession;
  readonly swap: OwnerSwap;
}

type Adopt = typeof adoptProjectedStandalone;

function project(adopt: Adopt = adoptProjectedStandalone, mode: "standalone" | "shared" = "standalone", bridged = true): Projected {
  const replica = fakeReplica(), clock = fakeClock();
  let given: SharedOwnerPorts | null = null, owner: SharedDocumentSession | null = null;
  const swap = adopt(ports => {
    given = ports;
    const make = mode === "standalone" ? createProjectedStandaloneSession : createSharedSession;
    owner = make({
      replica: replica.port, entry: bridged ? ports.entry : enterSharedDocument, undo: { record: () => {} },
      effects: ports.effects, capability: ports.capability, report: error => { throw error; }, timers: clock, after: ports.after
    }, "adopt");
    return owner;
  }, capabilities(mode));
  return {
    replica, clock, swap,
    given: () => { if (!given) throw new Error("not built"); return given; },
    owner: () => { if (!owner) throw new Error("not built"); return owner; }
  };
}

function hydrated(adopt: Adopt = adoptProjectedStandalone, mode: "standalone" | "shared" = "standalone", title = "Projected"): Projected {
  const made = project(adopt, mode);
  made.replica.write("hydration", projection(title, ["R1", "R2"]));
  return made;
}

function editing(made: Projected, title: string, derive: readonly string[] = []) {
  made.replica.script(() => {
    made.replica.write("local-command", projection(title, ["R1", "R2"]));
    return { ok: true };
  });
  assert.ok(LENGTH);
  return runCommand(sharedCommand("edit", [LENGTH], { derive }));
}

test("a projected standalone owner is projected but not shared, and the native editor answers only once a backend is installed", () => {
  const bridge = start();
  try {
    assert.deepEqual([projectedSession(), sharedSession(), nativeEditorActive()], [false, false, false]);
    hydrated();
    const uninstall = installNativeBackend(backend());
    try {
      assert.deepEqual([projectedSession(), sharedSession(), nativeEditorActive(), sharedPeerProjection(), sharedRecoverySession()],
        [true, false, true, false, null]);
    } finally { uninstall(); }
    assert.equal(nativeEditorActive(), false);
  } finally { bridge.stop(); }
  assert.deepEqual([projectedSession(), sharedSession()], [false, false]);
});

test("a projected standalone owner keeps every standalone capability allowed, unlike a shared owner", () => {
  const bridge = start();
  try {
    const made = hydrated();
    assert.equal(made.given().capability, currentCapabilities());
    for (const name of STANDALONE_NAMES) assert.deepEqual(currentCapabilities()[name](), { allowed: true }, name);
    assert.deepEqual(currentCapabilities().edit(), { allowed: true });
    made.swap.restore();
    hydrated(adoptShared, "shared");
    for (const name of STANDALONE_NAMES) assert.equal(currentCapabilities()[name]().allowed, false, name);
  } finally { bridge.stop(); }
});

test("a projected standalone owner gets the bridge's dirty, draft, save and refresh effects", () => {
  const bridge = start();
  try {
    const made = hydrated();
    assert.deepEqual(bridge.effects, [], "hydration is not an edit");
    const outcome = editing(made, "Edited", ["counts"]);
    assert.equal(outcome.kind, "applied");
    const generation = liveSession().generation();
    assert.deepEqual(bridge.effects, ["dirty:" + generation, "draft:" + generation, "save:" + generation]);
    made.clock.advance(1000);
    assert.deepEqual(bridge.refreshed, [["counts"]]);
    made.given().effects.refresh(new Set(["direct"]));
    assert.deepEqual(bridge.refreshed, [["counts"], ["direct"]]);
    made.replica.write("remote", projection("Remote", ["R1", "R2"]));
    assert.equal(bridge.effects.length, 3, "a remote change records and saves nothing");
  } finally { bridge.stop(); }
});

test("a native publication with the local origin advances a projected standalone owner and runs the bridge's dirty, draft and save", () => {
  const bridge = start();
  try {
    const publication = nativePublication();
    const swap = adoptProjectedStandalone(ports => createSharedSession({
      replica: publication.replica, entry: ports.entry, undo: { record: () => {} },
      effects: ports.effects, capability: ports.capability, report: error => { throw error; }, timers: fakeClock(), after: ports.after
    }), capabilities("standalone"));
    swap.commit();
    publication.publish(projection("Hydrated", ["R1", "R2"]), "hydration");
    const hydratedAt = liveSession().generation();
    assert.deepEqual(bridge.effects, [], "hydration is not an edit");
    publication.publish(projection("Typed", ["R1", "R2"]), "local", false);
    const generation = liveSession().generation();
    assert.equal(generation, hydratedAt + 1);
    assert.deepEqual(bridge.effects, ["dirty:" + generation, "draft:" + generation, "save:" + generation]);
    assert.deepEqual(bridge.heard.slice(-2), ["adopt", "edit"]);
    assert.deepEqual([currentDocument()?.title, projectedSession(), sharedSession(), sharedPeerProjection()], ["Typed", true, false, false]);
    publication.publish(projection("Theirs", ["R1", "R2"]), "remote");
    assert.deepEqual([liveSession().generation(), bridge.effects.length], [generation, 3], "a remote publication records and saves nothing");
  } finally { bridge.stop(); }
});

test("a shared owner keeps dirty, draft and save silent but still refreshes", () => {
  const bridge = start();
  try {
    const made = hydrated(adoptShared, "shared");
    assert.equal(editing(made, "Edited", ["counts"]).kind, "applied");
    assert.deepEqual(bridge.effects, []);
    made.clock.advance(1000);
    assert.deepEqual(bridge.refreshed, [["counts"]]);
  } finally { bridge.stop(); }
});

test("currentDocument reads the projected document that came through the bridge's entry", () => {
  const bridge = start();
  try {
    const made = hydrated();
    assert.equal(currentDocument()?.title, "Projected");
    assert.deepEqual(currentDocument()?.rows.map(row => row.id), ["R1", "R2"]);
    assert.equal(liveSession().read(doc => doc?.title), "Projected");
    made.replica.write("remote", projection("Remote", ["R2"]));
    assert.deepEqual([currentDocument()?.title, currentDocument()?.rows.length], ["Remote", 1]);
    made.swap.restore();
    project(adoptProjectedStandalone, "standalone", false).replica.write("hydration", projection("Elsewhere"));
    assert.throws(() => currentDocument(), /^Error: The shared projection did not come through the bridge's entry$/);
  } finally { bridge.stop(); }
});

const LEGACY_MEMBERS: readonly [string, () => unknown][] = [
  ["held", () => standaloneSession().held()],
  ["adopt", () => standaloneSession().adopt(projection("Other"))],
  ["absorbDisk", () => standaloneSession().absorbDisk(projection("Other"))],
  ["absorbRecovery", () => standaloneSession().absorbRecovery(projection("Other"))],
  ["absorbMerged", () => standaloneSession().absorbMerged("disk", null)],
  ["absorbReload", () => standaloneSession().absorbReload({ title: "Other", rows: [] })],
  ["settle", () => standaloneSession().settle("disk")],
  ["noteEdit", () => standaloneSession().noteEdit()]
];

for (const [member, call] of LEGACY_MEMBERS) {
  test(`the bridge's ${member} refuses on a shared owner without changing it`, () => {
    const bridge = start();
    try {
      hydrated(adoptShared, "shared");
      const before = [liveSession().epoch(), liveSession().generation(), currentDocument()?.title];
      assert.throws(call, new RegExp("^Error: " + SHARED_ONLY + member + "$"));
      assert.deepEqual([liveSession().epoch(), liveSession().generation(), currentDocument()?.title], before);
    } finally { bridge.stop(); }
  });
  if (member === "settle" || member === "noteEdit") {
    test(`the projected standalone bridge runs ${member} effects`, () => {
      const bridge = start();
      try {
        hydrated();
        const epoch = liveSession().epoch(), generation = liveSession().generation() + Number(member === "noteEdit");
        call();
        assert.deepEqual([liveSession().epoch(), liveSession().generation()], [epoch, generation]);
        assert.deepEqual(bridge.effects, ["dirty:" + generation, "draft:" + generation, "save:" + generation]);
        assert.equal(bridge.heard.at(-1), member === "noteEdit" ? "edit" : "adopt");
      } finally { bridge.stop(); }
    });
    continue;
  }
  test(`the bridge's ${member} refuses without a standalone engine factory and changes nothing`, () => {
    const bridge = start();
    try {
      hydrated();
      const before = { epoch: liveSession().epoch(), generation: liveSession().generation() };
      assert.throws(call, new RegExp("^Error: " + LEGACY + member + "$"));
      assert.deepEqual([liveSession().epoch(), liveSession().generation(), currentDocument()?.title], [before.epoch, before.generation, "Projected"]);
    } finally { bridge.stop(); }
  });
}

test("heldDocument refuses as legacy-only on a projected standalone owner and as shared on a shared owner", () => {
  const bridge = start();
  try {
    const made = hydrated();
    assert.throws(() => heldDocument(), /^Error: legacy session only: held$/);
    made.swap.restore();
    assert.equal(heldDocument()?.title, "Local");
    hydrated(adoptShared, "shared");
    assert.throws(() => heldDocument(), new RegExp("^Error: " + SHARED_ONLY + "held$"));
  } finally { bridge.stop(); }
});

function replayTask(planned: string[]): Replay & Stamp {
  return { name: "replay", plan: () => { planned.push("planned"); return null; } };
}

for (const member of ["replay", "amend", "stamp"] as const) {
  test(`the bridge's ${member} answers a legacy-only rejection on a projected standalone owner without planning`, () => {
    const bridge = start();
    try {
      hydrated();
      const planned: string[] = [];
      assert.deepEqual(standaloneSession()[member](replayTask(planned)), { kind: "rejected", reason: LEGACY + member });
      if (member !== "stamp") {
        assert.deepEqual(bridge.route()[member === "replay" ? "run" : "amend"](replayTask(planned)), { kind: "rejected", reason: LEGACY + member });
      }
      assert.deepEqual(planned, []);
    } finally { bridge.stop(); }
  });
}

test("a remote removal on a projected standalone owner never tells the beat-removal listeners", () => {
  const bridge = start();
  const removed: string[][] = [];
  const off = onBeatsRemoving(ids => { removed.push([...ids]); });
  try {
    const projected = hydrated();
    projected.replica.write("remote", projection("Projected", ["R1"]));
    assert.deepEqual(removed, []);
    projected.swap.restore();
    const shared = hydrated(adoptShared, "shared");
    shared.replica.write("remote", projection("Projected", ["R1"]));
    assert.deepEqual(removed, [["R2"]], "setup: the shared owner does tell them");
  } finally { off(); bridge.stop(); }
});

test("a projected standalone owner can enter a shared session, and restore puts it back", () => {
  const bridge = start();
  try {
    const solo = hydrated();
    solo.swap.commit();
    const lifetime = saveDocumentLifetime();
    const replaced = bridge.replaced();
    const shared = hydrated(adoptShared, "shared", "Shared");
    assert.deepEqual([sharedSession(), projectedSession(), currentDocument()?.title, sharedRecoverySession() === shared.owner()],
      [true, true, "Shared", true]);
    assert.deepEqual(shared.given().after, { epoch: solo.owner().epoch(), generation: solo.owner().generation() });
    shared.swap.restore();
    assert.deepEqual([sharedSession(), projectedSession(), currentDocument()?.title, sharedRecoverySession()], [false, true, "Projected", null]);
    assert.equal(saveDocumentLifetime(), lifetime);
    assert.equal(bridge.replaced(), replaced + 2);
    for (const name of STANDALONE_NAMES) assert.deepEqual(currentCapabilities()[name](), { allowed: true }, name);
    assert.equal(shared.replica.observers(), 0, "the shared owner is disposed");
    solo.replica.write("remote", projection("Still heard", ["R1", "R2"]));
    assert.equal(currentDocument()?.title, "Still heard");
  } finally { bridge.stop(); }
});

test("a projected standalone owner that entered a shared session commits it and disposes itself", () => {
  const bridge = start();
  try {
    const solo = hydrated();
    solo.swap.commit();
    const shared = hydrated(adoptShared, "shared", "Shared");
    shared.swap.commit();
    assert.equal(solo.replica.observers(), 0);
    assert.throws(() => hydrated(adoptProjectedStandalone), /^Error: The document session is shared already$/);
    assert.equal(sharedSession(), true);
  } finally { bridge.stop(); }
});

for (const kind of ["standalone", "shared"] as const) {
  const enter = kind === "shared" ? adoptShared : adoptProjectedStandalone;

  function suspendable(suspendInput: () => () => void) {
    const replica = fakeReplica();
    adoptProjectedStandalone(ports => ({ ...createSharedSession({
      replica: replica.port, entry: ports.entry, undo: { record: () => {} },
      effects: ports.effects, capability: ports.capability, report: error => { throw error; }, timers: fakeClock(), after: ports.after
    }), suspendInput }), capabilities("standalone")).commit();
    replica.write("hydration", projection("Solo", ["R1", "R2"]));
    return replica;
  }

  test(`a ${kind} candidate is disposed, unannounced, when the solo owner cannot suspend its input`, () => {
    const bridge = start(), candidate = fakeReplica();
    try {
      const solo = suspendable(() => { throw new Error("suspend failed"); });
      const lifetime = saveDocumentLifetime(), capability = currentCapabilities(), replaced = bridge.replaced();
      assert.throws(() => enter(ports => createSharedSession({
        replica: candidate.port, entry: ports.entry, undo: { record: () => {} },
        effects: ports.effects, capability: ports.capability, report: error => { throw error; }, timers: fakeClock(), after: ports.after
      }), capabilities(kind)), /^Error: suspend failed$/);
      assert.equal(candidate.observers(), 0);
      assert.deepEqual([projectedSession(), sharedSession(), currentDocument()?.title], [true, false, "Solo"]);
      assert.deepEqual([saveDocumentLifetime() === lifetime, currentCapabilities() === capability, bridge.replaced()], [true, true, replaced]);
      solo.write("remote", projection("Still heard", ["R1", "R2"]));
      assert.equal(currentDocument()?.title, "Still heard");
    } finally { bridge.stop(); }
  });

  test(`a ${kind} owner suspends the solo input once, and restoring resumes it once`, () => {
    const bridge = start(), calls: string[] = [];
    try {
      suspendable(() => { calls.push("suspend"); return () => { calls.push("resume " + String(currentDocument()?.title)); }; });
      const next = hydrated(enter, kind, "Next");
      assert.deepEqual(calls, ["suspend"]);
      next.swap.restore();
      next.swap.restore();
      assert.deepEqual(calls, ["suspend", "resume Solo"]);
    } finally { bridge.stop(); }
  });
}

test("a replacement leaves a projected standalone owner, restores the latest legacy capability override and ends projection", () => {
  const bridge = start();
  try {
    const legacyOverride: CapabilityPort = { ...capabilities("standalone"), bundles: () => ({ allowed: false, reason: "no-bundles" }) };
    adoptReplacement(migrateRows(projection("Override"), bridge.migration.ports), legacyOverride);
    assert.deepEqual(currentCapabilities().bundles(), { allowed: false, reason: "no-bundles" });
    const narrow: CapabilityPort = { ...capabilities("standalone"), moves: () => ({ allowed: false, reason: "narrow" }) };
    const replica = fakeReplica(), clock = fakeClock();
    adoptProjectedStandalone(ports => createSharedSession({
      replica: replica.port, entry: ports.entry, undo: { record: () => {} },
      effects: ports.effects, capability: ports.capability, report: error => { throw error; }, timers: clock, after: ports.after
    }), narrow);
    replica.write("hydration", projection("Projected", ["R1", "R2"]));
    assert.deepEqual(currentCapabilities().moves(), { allowed: false, reason: "narrow" });
    const before = { epoch: liveSession().epoch(), generation: liveSession().generation() };
    adoptReplacement(migrateRows(projection("Opened"), bridge.migration.ports));
    assert.deepEqual([projectedSession(), sharedSession(), currentDocument()?.title, heldDocument()?.title], [false, false, "Opened", "Opened"]);
    assert.deepEqual([liveSession().epoch(), liveSession().generation()], [before.epoch + 1, before.generation]);
    assert.deepEqual(currentCapabilities().moves(), { allowed: true });
    assert.deepEqual(currentCapabilities().bundles(), { allowed: false, reason: "no-bundles" });
    for (const name of STANDALONE_NAMES) if (name !== "bundles") assert.deepEqual(currentCapabilities()[name](), { allowed: true }, name);
    assert.equal(replica.observers(), 0, "the projected owner is disposed");
    assert.equal(bridge.heard.at(-1), "adopt");
  } finally { bridge.stop(); }
});

test("command refusal notices do not claim a shared session on a projected standalone owner", () => {
  const bridge = start();
  const shown: string[] = [];
  const notices = { show: (message: string) => { shown.push(message); return { isConnected: false, dismiss: () => {}, removeEventListener: () => {} }; } };
  const guard = sharedCommandGuard(projectedSession, notices, sharedSession);
  const refuse = sharedCommandRefusalNotice(notices);
  try {
    assert.equal(guard.refuseUnsupported(), false);
    const solo = hydrated();
    assert.equal(guard.refuseUnsupported(), true);
    refuse("legacy session only: stamp");
    assert.deepEqual(shown, ["This action is not available here yet.", "This action is not available here yet."]);
    shown.length = 0;
    solo.swap.restore();
    hydrated(adoptShared, "shared");
    assert.equal(guard.refuseUnsupported(), true);
    assert.deepEqual(shown, ["This is not available in a shared session yet."]);
  } finally { bridge.stop(); }
});

test("a projected standalone owner is refused once the session has ended, and nothing is built", () => {
  const bridge = start();
  try {
    liveSession().dispose();
    let built = 0;
    assert.throws(() => adoptProjectedStandalone(() => { built++; throw new Error("built"); }, capabilities("standalone")),
      /^Error: The document session has ended$/);
    assert.deepEqual([built, projectedSession()], [0, false]);
  } finally { bridge.stop(); }
});

interface Backend extends SharedEditorBackend {
  readonly calls: string[];
}

function backend(tag = "installed", extra: Partial<SharedEditorBackend> = {}): Backend {
  const calls: string[] = [];
  const records = { tag } as unknown as NativeEditorRecords, find = { tag } as unknown as FindNativeAccess;
  return {
    calls,
    replica: fakeReplica().port,
    undo: () => { throw new Error("an installed backend routes no undo"); },
    bind: () => { calls.push("bind"); },
    unbind: () => { calls.push("unbind"); },
    settle: () => null,
    start: () => { calls.push("start"); },
    landing: () => null,
    live: () => {},
    dispose: () => { calls.push("dispose"); },
    nativeRecords: records,
    nativeFind: find,
    stopIngress: () => () => {},
    offlineReview: { readBeat: () => null, putBack: () => false },
    hasWriterPreview: beat => { calls.push("preview:" + beat); return true; },
    tagVisual: () => { calls.push("tag:" + tag); return true; },
    completeBeatTag: (_cell, pick) => { calls.push("complete:" + pick.name); return true; },
    changeTag: () => { calls.push("change:" + tag); return "written"; },
    bindWriterPaint: () => { calls.push("paint:" + tag); return undefined; },
    ...extra
  };
}

test("an installed backend answers only during a projected standalone owner and omits offline review and presence carets", () => {
  const bridge = start();
  const cell = document.createElement("div");
  const installed = backend();
  const uninstall = installNativeBackend(installed);
  try {
    assert.deepEqual([nativeEditorRecords(), nativeEditorFind(), nativeEditorActive()], [null, null, false]);
    assert.deepEqual([hasNativeWriterPreview("A"), completeSharedBeat(cell, { cat: "prop", name: "Cup", typed: "Cup" }), tagNativeVisual(cell)],
      [false, false, false]);
    assert.equal(changeSharedTag(cell, { kind: "remove" } as unknown as Parameters<typeof changeSharedTag>[1]), "refused");
    hydrated();
    assert.equal(nativeEditorRecords(), installed.nativeRecords);
    assert.equal(nativeEditorFind(), installed.nativeFind);
    assert.equal(nativeEditorActive(), true);
    assert.equal(hasNativeWriterPreview("A"), true);
    assert.equal(completeSharedBeat(cell, { cat: "prop", name: "Cup", typed: "Cup" }), true);
    assert.equal(tagNativeVisual(cell), true);
    assert.equal(changeSharedTag(cell, { kind: "remove" } as unknown as Parameters<typeof changeSharedTag>[1]), "written");
    assert.equal(bindNativeWriterPaint(cell), undefined);
    assert.deepEqual(installed.calls, ["preview:A", "complete:Cup", "tag:installed", "change:installed", "paint:installed"]);
    assert.deepEqual([nativeOfflineReview(), nativePresenceCarets()], [null, null]);
    adoptReplacement(migrateRows(projection("Legacy"), bridge.migration.ports));
    assert.deepEqual([nativeEditorRecords(), nativeEditorFind(), nativeEditorActive(), hasNativeWriterPreview("A")], [null, null, false, false]);
  } finally { uninstall(); bridge.stop(); }
});

test("an installed backend without stopIngress leaves the native editor inactive", () => {
  const bridge = start();
  const quiet = backend("quiet");
  Reflect.deleteProperty(quiet, "stopIngress");
  const uninstall = installNativeBackend(quiet);
  try {
    hydrated();
    assert.equal(nativeEditorActive(), false);
    assert.notEqual(nativeEditorRecords(), null);
  } finally { uninstall(); bridge.stop(); }
});

test("uninstalling is idempotent and never clears a backend installed later", () => {
  const bridge = start();
  const first = backend("first"), second = backend("second");
  const uninstallFirst = installNativeBackend(first);
  const uninstallSecond = installNativeBackend(second);
  try {
    hydrated();
    assert.equal(nativeEditorRecords(), second.nativeRecords);
    uninstallFirst();
    uninstallFirst();
    assert.equal(nativeEditorRecords(), second.nativeRecords);
    const uninstallAgain = installNativeBackend(first);
    uninstallSecond();
    assert.equal(nativeEditorRecords(), first.nativeRecords, "the stale uninstall of second leaves first in place");
    uninstallAgain();
    uninstallAgain();
    assert.equal(nativeEditorRecords(), null);
  } finally { uninstallSecond(); bridge.stop(); }
  assert.deepEqual([first.calls, second.calls], [[], []], "installing never binds, starts or disposes a backend");
});

function switchPorts(): SharedSwitchPorts {
  const migration = fakeMigration(), clock = fakeClock();
  let ids = 0;
  const can = () => ({ allowed: true as const });
  return {
    opening: { openingPending: () => false },
    refusal: () => null,
    commandRefused: undefined,
    settle: () => {},
    detach: () => {},
    common: { edit: can, comment: can },
    standalone: capabilities("standalone"),
    migrate: raw => migrateRows(raw, migration.ports),
    docId: () => "d" + String(++ids).padStart(32, "0"),
    editor: () => "Ada",
    report: error => { throw error; },
    timers: clock,
    now: () => 0
  };
}

test("a running shared backend takes precedence over the installed one until the shared session is left", async () => {
  const migration = fakeMigration();
  const stops = [startDocumentGuard(false, error => { throw error; }), startUndo(undoPorts())];
  stops.push(startSessionBridge({
    entry: raw => migrateRows(raw, migration.ports),
    undo: { adapter: undoSessionPort(), route: routeUndoReplays },
    effects: { dirty: () => {}, draft: () => {}, save: () => {}, refresh: () => {} },
    capability: capabilities("standalone"), editor: { name: () => "Ada" }, records: () => null,
    attribution: { attribute: () => null }, report: error => { throw error; }, timers: fakeClock()
  }));
  const installed = backend("installed");
  stops.push(installNativeBackend(installed));
  const ports = switchPorts();
  try {
    standaloneSession().adopt(projection("Local"));
    hydrated().swap.commit();
    assert.deepEqual([projectedSession(), sharedSession(), nativeEditorRecords() === installed.nativeRecords], [true, false, true]);
    const replica = fakeReplica();
    const running = backend("running", {
      replica: replica.port,
      undo: () => ({ actions: { undo: () => ({ kind: "noop" }), redo: () => ({ kind: "noop" }) }, breakGroup: () => {} }) as unknown as
        ReturnType<SharedEditorBackend["undo"]>,
      start: () => { replica.write("hydration", projection("Shared")); },
      landing: currentDocument
    });
    const seenAtReplace: unknown[] = [];
    const stopReplaced = onDocumentReplaced(() => {
      if (sharedSession()) seenAtReplace.push(nativeEditorRecords());
    }, "session");
    try {
      const entered = await enterSharedSession(ports, () => running);
      assert.deepEqual(entered, { ok: true });
      assert.deepEqual(seenAtReplace, [null], "shared entry does not expose the outgoing standalone backend");
    } finally { stopReplaced(); }
    assert.deepEqual([sharedSession(), currentDocument()?.title], [true, "Shared"]);
    assert.equal(nativeEditorRecords(), running.nativeRecords);
    assert.equal(nativeEditorFind(), running.nativeFind);
    assert.equal(nativeOfflineReview(), running.offlineReview);
    const cell = document.createElement("div");
    tagNativeVisual(cell);
    changeSharedTag(cell, { kind: "remove" } as unknown as Parameters<typeof changeSharedTag>[1]);
    bindNativeWriterPaint(cell);
    assert.deepEqual(running.calls.filter(call => call.includes(":")), ["tag:running", "change:running", "paint:running"]);
    assert.deepEqual(installed.calls, []);
    const seenAtLeave: unknown[] = [];
    const stopLeave = onDocumentReplaced(() => {
      if (!sharedSession()) seenAtLeave.push([nativeEditorRecords(), nativeEditorActive()]);
    }, "session");
    try {
      assert.deepEqual(leaveSharedSession(ports), { ok: true });
      assert.deepEqual(seenAtLeave, [[null, false]], "shared leave does not expose the outgoing shared backend");
    } finally { stopLeave(); }
    assert.deepEqual([sharedSession(), projectedSession(), currentDocument()?.title], [false, false, "Shared"]);
    assert.equal(nativeEditorRecords(), null);
    assert.equal(nativeEditorActive(), false);
    assert.equal(nativeOfflineReview(), null);
  } finally { while (stops.length) stops.pop()?.(); }
});
