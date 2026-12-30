import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { TestContext } from "node:test";
import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import * as Y from "yjs";
import { readHistoryRestoreSignal } from "../../../../shared/collaboration-restore.ts";
import { readInvitationSeed } from "../../../../src/adapters/collab/native/invitation-snapshot.ts";
import { nativeStoreSession } from "../../../../src/adapters/collab/native/local-store.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import type { NativeRelayEvent } from "../../../../src/adapters/collab/native/relay.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { fixture, STORE_OPTIONS } from "./local-store-fixture.ts";
import { anchor, relaySeed, written } from "./restore-harness.ts";
import { EMPTY_COPY } from "./shared-seed.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

const statusField = (id: string) => ({ kind: "beat", id, field: "status" } as const);
const restoreEvents = (events: NativeRelayEvent[]) => events.filter(event => event.kind === "restored");
const journalOptions = { ...STORE_OPTIONS, noticeJournal: true as const };

async function setup(t: TestContext) {
  const kit = serverHarness(t);
  const run = kit.launch();
  const port = await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), relaySeed());
  assert.ok(owner && guest);
  const http = sharedHistoryHttp(`http://127.0.0.1:${port}`, scriptId, owner.token);
  const writer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => writer.relay.status().firstSyncDone || undefined);
  const prepare = async (sequence: number) => {
    const marker = await http.read(sequence, t.signal);
    return prepareNativeHistoryRestore(await writer.relay.readHistoryBase(t.signal), marker);
  };
  const latest = async () => {
    const { cuts: [cut] } = await http.list(t.signal);
    assert.ok(cut && cut.kind !== "legacy");
    return cut.sequence;
  };
  const waitForStore = (start = run.messages.length) => {
    return kit.until(() => run.messages.slice(start).includes(`stored:${scriptId}`) || undefined);
  };
  return { kit, run, port, scriptId, guest, writer, http, prepare, latest, waitForStore };
}

for (const restore of ["waiting to connect", "already in seed", "none"] as const) {
  test(`a fresh IndexedDB invitation catches up with restore ${restore}`, async t => {
    const f = await setup(t);
    const stored = f.waitForStore();
    written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "new ", {}));
    await stored;
    const proposal = await f.prepare(1);
    assert.ok(proposal.update);
    assert.equal(Y.decodeUpdate(proposal.update).structs.length, 0);
    const beforeSequence = await f.latest();
    if (restore === "already in seed") assert.equal(await f.http.restore(1, proposal, "Owner", t.signal), "restored");
    const { state, lastRestore } = await readInvitationSeed(`ws://127.0.0.1:${f.port}`, f.scriptId, f.guest.token, t.signal);
    assert.equal(lastRestore, restore === "already in seed" ? beforeSequence : 0);
    const { store } = fixture();
    const replica = await store.open(f.scriptId, journalOptions);
    assert.equal(replica.kind, "opened");
    assert.equal(replica.restored, false);
    assert.equal(replica.seed(state), true);
    const session = replica.session;
    const storeSession = nativeStoreSession(session);
    assert.ok(storeSession && lastRestore !== undefined);
    storeSession.rememberRestore(lastRestore);
    assert.equal(session.document().rows[0]?.audioText, restore === "already in seed" ? "alpha" : "new alpha");
    assert.equal((await replica.flush()).kind, "stored");

    const signals = new RelaySignals(AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]));
    const bridge = new RelayBridge(`ws://127.0.0.1:${f.port}`, signals, ORIGIN);
    t.after(() => bridge.close());
    const uploads: (() => void)[] = [];
    let held = true;
    bridge.configure = link => { link.upload = (_, forward) => { if (held) uploads.push(forward); else forward(); }; };
    const events: NativeRelayEvent[] = [];
    const relay = openFormat4Relay(session, {
      url: await bridge.listen(), name: f.scriptId, token: f.guest.token, sessionOptions: journalOptions, reopen: replica.reopen,
      onEvent(event) {
        events.push(event);
        if (event.kind === "synced") relay.releaseOfflineGate();
        signals.notify();
      }
    });
    t.after(async () => { relay.close(); await replica.closed; });
    await signals.until(() => bridge.links.length === 1 || undefined);
    written(session.commands.setField(statusField("B"), "ready"));
    written(session.commands.setField(statusField("C"), "shot"));
    written(session.commands.undo());
    if (restore === "waiting to connect") assert.equal(await f.http.restore(1, proposal, "Owner", t.signal), "restored");
    held = false;
    uploads.forEach(forward => forward());
    await signals.until(() => events.some(event => event.kind === "synced") || undefined);
    await f.kit.until(() => f.writer.session.document().rows[1]?.status === "ready" || undefined);
    assert.equal(session.document().rows[0]?.audioText, restore === "none" ? "new alpha" : "alpha");
    assert.deepEqual(session.document(), f.writer.session.document());
    if (restore === "waiting to connect") {
      assert.deepEqual(restoreEvents(events), [{ kind: "restored", beforeSequence }]);
      assert.equal(session.commands.undo().kind, "unchanged");
      assert.equal(session.commands.redo().kind, "unchanged");
    } else {
      assert.deepEqual(restoreEvents(events), []);
      written(session.commands.redo());
      written(session.commands.undo());
      written(session.commands.undo());
    }
    written(session.commands.setField(statusField("C"), "ready"));
    if (restore === "waiting to connect") {
      relay.reconnectWithToken(f.guest.token);
      await signals.until(() => events.filter(event => event.kind === "synced").length === 2 || undefined);
      assert.deepEqual(restoreEvents(events), [{ kind: "restored", beforeSequence }]);
    }
    written(session.commands.undo());
    assert.equal(session.document().rows[2]?.status, "todo");
  });
}

test("the invitation pairs the seed with its own sync checkpoint when a later restore is already on the wire", async t => {
  const f = await setup(t);
  const stored = f.waitForStore();
  written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "new ", {}));
  await stored;
  const proposal = await f.prepare(1);
  const beforeSequence = await f.latest();
  const signals = new RelaySignals(AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]));
  const upstream = `ws://127.0.0.1:${f.port}`;
  const bridge = new RelayBridge(upstream, signals, ORIGIN);
  t.after(() => bridge.close());
  let buffered: (() => void)[] | undefined;
  bridge.configure = link => {
    link.download = (frame, forward) => {
      const decoder = createDecoder(frame);
      readVarString(decoder);
      const signal = readVarUint(decoder) === MessageType.Stateless && readHistoryRestoreSignal(readVarString(decoder));
      if (signal && signal.kind === "sync") buffered = [];
      if (buffered) buffered.push(forward);
      else forward();
    };
  };
  let captured = false;
  const reading = readInvitationSeed(await bridge.listen(), f.scriptId, f.guest.token, t.signal).then(result => {
    captured = true;
    return result;
  });
  const waiting = await signals.until(() => buffered);
  assert.equal(await f.http.restore(1, proposal, "Owner", t.signal), "restored");
  await signals.until(() => waiting.length >= 3 || undefined);
  assert.equal(captured, false);
  buffered = undefined;
  waiting.forEach(forward => forward());
  const original = await reading;
  const latest = await readInvitationSeed(upstream, f.scriptId, f.guest.token, t.signal);
  for (const [result, sequence, text] of [[original, 0, "new alpha"], [latest, beforeSequence, "alpha"]] as const) {
    const opened = openNativeSession({ kind: "stored-script", state: result.state }, STORE_OPTIONS);
    try {
      assert.equal(result.lastRestore, sequence);
      assert.equal(opened.document().rows[0]?.audioText, text);
    } finally { opened.close(); }
  }
});

async function connectedHistory(t: TestContext, storeAfter?: "B" | "C") {
  const f = await setup(t);
  const peer = f.kit.copy(f.port, { kind: "empty" }, f.scriptId, f.guest.token);
  await f.kit.until(() => peer.relay.status().firstSyncDone || undefined);
  const saved = f.waitForStore();
  written(peer.session.commands.setField(statusField("B"), "ready"));
  if (storeAfter === "B") await saved;
  written(peer.session.commands.setField(statusField("C"), "shot"));
  if (storeAfter === "C") await saved;
  written(peer.session.commands.undo());
  await saved;
  await f.kit.until(() => peer.relay.status().serverSaved || undefined);
  // why: A durable Undo can still be waiting for its history cut when the preceding status edit has already stored.
  async function currentCut() {
    for (;;) {
      const start = f.run.messages.length;
      const target = await f.latest();
      const marker = await f.http.read(target, t.signal);
      const before = prepareNativeHistoryRestore(await f.writer.relay.readHistoryBase(t.signal), marker);
      if (Y.equalSnapshots(Y.decodeSnapshotV2(marker), Y.decodeSnapshotV2(before.expectedSnapshot))) return { target, before };
      await f.waitForStore(start);
    }
  }
  const { target, before } = await currentCut();
  const stored = f.waitForStore();
  written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "new ", {}));
  await stored;
  await f.kit.until(() => f.writer.relay.status().serverSaved && peer.text() === "new alpha" || undefined);
  const proposal = await f.prepare(target);
  assert.ok(proposal.update);
  assert.equal(Y.decodeUpdate(proposal.update).structs.length, 0);
  return { ...f, peer, target, before, proposal };
}

test("a connected delete-only restore clears prior history before a new edit can be recorded", async t => {
  const f = await connectedHistory(t, "C");
  const originalSequence = await f.latest();
  let newEdit: string | undefined;
  const stop = f.peer.session.subscribe(change => {
    if (change.kind !== "changed" || newEdit || f.peer.text() !== "alpha") return;
    newEdit = f.peer.session.commands.setField(statusField("C"), "shot").kind;
  });
  t.after(stop);

  assert.equal(await f.http.restore(f.target, f.proposal, "Owner", t.signal), "restored");
  await f.kit.until(() => restoreEvents(f.peer.events).length && restoreEvents(f.writer.events).length || undefined);
  stop();
  assert.equal(newEdit, "written");
  assert.equal(restoreEvents(f.peer.events)[0]?.beforeSequence, originalSequence);
  assert.equal(restoreEvents(f.writer.events)[0]?.beforeSequence, originalSequence);
  written(f.peer.session.commands.undo());
  assert.equal(f.peer.session.document().rows[2]?.status, "todo");
  assert.equal(f.peer.session.commands.undo().kind, "unchanged");
  assert.equal(f.peer.session.document().rows[1]?.status, "ready");
});

test("a restore applied during nested holds clears Undo and Redo before commands resume", async t => {
  const f = await connectedHistory(t, "B");
  const release = f.peer.session.holdIngress();
  const releaseInner = f.peer.session.holdIngress();
  assert.equal(await f.http.restore(f.target, f.proposal, "Owner", t.signal), "restored");
  await f.kit.until(() => f.peer.text() === "alpha" && restoreEvents(f.writer.events).length || undefined);
  assert.deepEqual(restoreEvents(f.peer.events), []);
  release();
  assert.deepEqual(f.peer.session.commands.redo(), { kind: "refused", reason: "busy" });
  releaseInner();
  assert.equal(f.peer.session.commands.undo().kind, "unchanged");
  assert.equal(f.peer.session.commands.redo().kind, "unchanged");
  await f.kit.until(() => restoreEvents(f.peer.events).length || undefined);
  assert.equal(restoreEvents(f.peer.events).length, 1);
  written(f.peer.session.commands.setField(statusField("C"), "shot"));
  written(f.peer.session.commands.undo());
});

test("ordinary edits, a stale proposal and a verified no-op preserve personal Undo and Redo", async t => {
  const f = await connectedHistory(t);
  assert.equal(await f.http.restore(f.target, f.before, "Owner", t.signal), "stale");
  const latest = await f.latest();
  assert.equal(await f.http.restore(latest, await f.prepare(latest), "Owner", t.signal), "noop");
  assert.deepEqual(restoreEvents(f.peer.events), []);
  written(f.peer.session.commands.redo());
  assert.equal(f.peer.session.document().rows[2]?.status, "shot");
  written(f.peer.session.commands.undo());
  written(f.peer.session.commands.undo());
  assert.equal(f.peer.session.document().rows[1]?.status, "todo");
});

test("an offline session catches up after a relay restart and ignores the same marker on its next reconnect", async t => {
  const f = await setup(t);
  const signals = new RelaySignals(AbortSignal.any([t.signal, AbortSignal.timeout(20_000)]));
  const bridge = new RelayBridge(`ws://127.0.0.1:${f.port}`, signals, ORIGIN);
  t.after(() => bridge.close());
  const url = await bridge.listen();
  const sessionOptions = { actor: "writer", sanitize: (text: unknown) => typeof text === "string" ? text : "", noticeJournal: true as const };
  const session = openNativeSession(EMPTY_COPY, sessionOptions);
  const events: NativeRelayEvent[] = [];
  const relay = openFormat4Relay(session, {
    url, name: f.scriptId, token: f.guest.token, sessionOptions,
    onEvent(event) { events.push(event); signals.notify(); }
  });
  t.after(relay.close);
  const settled = () => relay.status().connected && relay.status().firstSyncDone && relay.status().pendingChangeCount === 0;
  await signals.until(() => settled() || undefined);
  const stored = f.waitForStore();
  written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "new ", {}));
  await stored;
  session.subscribe(() => signals.notify());
  await signals.until(() => session.document().rows[0]?.audioText === "new alpha" || undefined);

  let queued: (() => void)[] | null = [];
  bridge.configure = link => { link.upload = (_, forward) => { if (queued) queued.push(forward); else forward(); }; };
  bridge.links[0]?.cut();
  await signals.until(() => !relay.status().connected || undefined);
  written(session.commands.setField(statusField("B"), "ready"));
  written(session.commands.setField(statusField("C"), "shot"));
  written(session.commands.undo());
  const beforeSequence = await f.latest();
  assert.equal(await f.http.restore(1, await f.prepare(1), "Owner", t.signal), "restored");
  f.writer.close();
  assert.equal((await f.run.stop("clean")).code, 0);
  const restarted = f.kit.launch({ SPLITPAGE_PORT: String(f.port) });
  assert.equal(await restarted.port(), f.port);
  let typedAfterCatchUp: string | undefined;
  const stop = session.subscribe(change => {
    if (change.kind !== "changed" || typedAfterCatchUp || session.document().rows[0]?.audioText !== "alpha") return;
    typedAfterCatchUp = session.commands.setField(statusField("C"), "ready").kind;
  });
  t.after(stop);
  const waiting = queued;
  queued = null;
  waiting?.forEach(send => send());

  await signals.until(() => restoreEvents(events).length && settled() || undefined);
  stop();
  assert.deepEqual(restoreEvents(events), [{ kind: "restored", beforeSequence }]);
  assert.equal(typedAfterCatchUp, "written");
  assert.equal(session.document().rows[0]?.audioText, "alpha");
  assert.equal(session.document().rows[1]?.status, "ready");
  assert.equal(session.commands.redo().kind, "unchanged");
  written(session.commands.undo());
  assert.equal(session.document().rows[2]?.status, "todo");
  assert.equal(session.commands.undo().kind, "unchanged");
  written(session.commands.redo());
  await signals.until(() => settled() || undefined);
  const returning = bridge.links.length;
  bridge.links.at(-1)?.cut();
  await signals.until(() => bridge.links.length > returning && settled() || undefined);
  const fresh = f.kit.copy(f.port, { kind: "empty" }, f.scriptId, f.guest.token);
  await f.kit.until(() => fresh.relay.status().firstSyncDone || undefined);
  written(fresh.session.commands.setField(statusField("A"), "ready"));
  await f.kit.until(() => fresh.pending() === 0 || undefined);
  assert.deepEqual(restoreEvents(fresh.events), []);
  assert.equal(restoreEvents(events).length, 1);
  written(session.commands.undo());
});

for (const [label, previousRestore, interveningRestore] of [
  ["clears offline history after a missed restore", true, true],
  ["keeps offline history after a previously acknowledged restore", true, false],
  ["catches up an older retained copy without an acknowledgement", false, true]
] as const) {
  test(`an IndexedDB reopen ${label}`, async t => {
    const f = await setup(t);
    let beforeEdit = 1;
    if (previousRestore) {
      const committed = f.waitForStore();
      written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "old ", {}));
      await committed;
      assert.equal(await f.http.restore(1, await f.prepare(1), "Owner", t.signal), "restored");
      beforeEdit = await f.latest();
    }
    const extra = f.waitForStore();
    written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "new ", {}));
    await extra;

    const { store } = fixture();
    const signals = new RelaySignals(AbortSignal.any([t.signal, AbortSignal.timeout(10_000)]));
    const bridge = new RelayBridge(`ws://127.0.0.1:${f.port}`, signals, ORIGIN);
    t.after(() => bridge.close());
    const url = await bridge.listen();
    async function openCopy() {
      const replica = await store.open(f.scriptId, journalOptions);
      assert.equal(replica.kind, "opened");
      if (!replica.restored) {
        const { state, lastRestore } = await readInvitationSeed(`ws://127.0.0.1:${f.port}`, f.scriptId, f.guest.token, t.signal);
        assert.equal(replica.seed(state), true);
        assert.ok(lastRestore !== undefined);
        nativeStoreSession(replica.session)?.rememberRestore(lastRestore);
      }
      const events: NativeRelayEvent[] = [];
      const relay = openFormat4Relay(replica.session, {
        url, name: f.scriptId, token: f.guest.token, sessionOptions: journalOptions, reopen: replica.reopen,
        onEvent(event) {
          events.push(event);
          if (event.kind === "synced") relay.releaseOfflineGate();
          signals.notify();
        }
      });
      t.after(async () => { relay.close(); await replica.closed; });
      return { replica, relay, session: replica.session, events };
    }
    const original = await openCopy();
    await signals.until(() => original.events.some(event => event.kind === "synced") || undefined);
    assert.equal(original.replica.restored, false);
    assert.deepEqual(restoreEvents(original.events), []);
    original.relay.close();
    assert.equal((await original.replica.closed).kind, "stored");

    const uploads: (() => void)[] = [];
    let held = true;
    bridge.configure = link => { link.upload = (_, forward) => { if (held) uploads.push(forward); else forward(); }; };
    const reopened = await openCopy();
    assert.equal(reopened.replica.restored, true);
    assert.equal(reopened.session.document().rows[0]?.audioText, "new alpha");
    written(reopened.session.commands.setField(statusField("B"), "ready"));
    written(reopened.session.commands.setField(statusField("C"), "shot"));
    written(reopened.session.commands.undo());
    let beforeSequence = await f.latest();
    if (interveningRestore) {
      const proposal = await f.prepare(beforeEdit);
      assert.ok(proposal.update);
      assert.equal(Y.decodeUpdate(proposal.update).structs.length, 0);
      assert.equal(await f.http.restore(beforeEdit, proposal, "Owner", t.signal), "restored");
      if (!previousRestore) {
        const later = f.waitForStore();
        written(f.writer.session.commands.typeText(anchor(f.writer.session, 0), "later ", {}));
        await later;
        beforeSequence = await f.latest();
        assert.equal(await f.http.restore(beforeEdit, await f.prepare(beforeEdit), "Owner", t.signal), "restored");
      }
    }
    held = false;
    uploads.forEach(forward => forward());
    await signals.until(() => reopened.events.some(event => event.kind === "synced") || undefined);
    assert.equal(reopened.session.document().rows[0]?.audioText, interveningRestore ? "alpha" : "new alpha");
    await f.kit.until(() => f.writer.session.document().rows[1]?.status === "ready" || undefined);
    assert.deepEqual(reopened.session.document(), f.writer.session.document());
    if (interveningRestore) {
      assert.deepEqual(restoreEvents(reopened.events), [{ kind: "restored", beforeSequence }]);
      assert.equal(reopened.session.commands.undo().kind, "unchanged");
      assert.equal(reopened.session.commands.redo().kind, "unchanged");
    } else {
      assert.deepEqual(restoreEvents(reopened.events), []);
      written(reopened.session.commands.redo());
      written(reopened.session.commands.undo());
      written(reopened.session.commands.undo());
    }
    written(reopened.session.commands.setField(statusField("C"), "ready"));
    written(reopened.session.commands.undo());
    assert.equal(reopened.session.document().rows[2]?.status, "todo");
    reopened.relay.close();
    assert.equal((await reopened.replica.closed).kind, "stored");
    const reopenedAgain = await openCopy();
    await signals.until(() => reopenedAgain.events.some(event => event.kind === "synced") || undefined);
    assert.deepEqual(restoreEvents(reopenedAgain.events), []);
  });
}
