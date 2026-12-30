import assert from "node:assert/strict";
import test from "node:test";
import type { TestContext } from "node:test";
import { HocuspocusProvider, MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint, readVarUint8Array } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { messageYjsSyncStep1, messageYjsSyncStep2, messageYjsUpdate } from "y-protocols/sync";
import * as Y from "yjs";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { openWriter } from "../../../../collab-server/storage.ts";
import { DURABILITY_BARRIER, DURABLE_ACK, DURABLE_ACKS, STORAGE_UNAVAILABLE } from "../../../../shared/collaboration-durability.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import type { NativeRelayEvent, NativeRelayOptions } from "../../../../src/adapters/collab/native/relay.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import { StateFirstProvider } from "../../../../src/adapters/collab/native/state-first-provider.ts";
import { sharedPictureHttp } from "../../../../src/adapters/collab/native/picture-http.ts";
import { startSharedPictures } from "../../../../src/adapters/collab/native/shared-pictures.ts";
import { createBlobStore, createMemoryBlobBackend } from "../../../../src/adapters/storage/blob-store.ts";
import { imageRecordOf } from "../../../../src/core/document/media.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { createCollaborationState } from "../../../../src/application/collaboration/state.ts";
import { RelayBridge, RelaySignals, relayFrameType } from "./relay-harness.ts";
import { makePng, NAME, ORIGIN, serverHarness } from "./server-harness.ts";
import { journalProbe } from "./server-journal-probe.ts";
import { STORE_OPTIONS, typeAt } from "./local-store-fixture.ts";
import { EMPTY_COPY, RELAY_QUERY, sharedSeed } from "./shared-seed.ts";
import { structureScript } from "./structure-harness.ts";
import { png } from "./helpers.ts";

function frameType(frame: Buffer) {
  if (frame.length <= 1) return;
  const decoder = createDecoder(frame);
  readVarString(decoder);
  return readVarUint(decoder);
}

function stateless(frame: Buffer): string | undefined {
  if (frameType(frame) !== MessageType.Stateless) return;
  const decoder = createDecoder(frame);
  readVarString(decoder);
  readVarUint(decoder);
  return readVarString(decoder);
}

function requestId(frame: Buffer, kind: string): string | undefined {
  const payload = stateless(frame);
  if (payload?.startsWith("{")) {
    const message: unknown = JSON.parse(payload);
    if (message && typeof message === "object" && "kind" in message && message.kind === kind &&
      "requestId" in message && typeof message.requestId === "string") return message.requestId;
  }
}

function controlFrame(type: MessageType, write: (encoder: ReturnType<typeof createEncoder>) => void): Uint8Array {
  const encoder = createEncoder();
  writeVarString(encoder, NAME);
  writeVarUint(encoder, type);
  write(encoder);
  return toUint8Array(encoder);
}

async function fixture(t: TestContext, prepare?: (directory: string) => void) {
  const kit = serverHarness(t);
  kit.seed();
  const { token } = kit.provision(NAME);
  prepare?.(kit.directory);
  const run = kit.launch({ SPLITPAGE_STORE_DEBOUNCE_MS: "60000", SPLITPAGE_STORE_MAX_DEBOUNCE_MS: "60000" });
  const port = await run.port();
  const signals = new RelaySignals(t.signal);
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, signals, ORIGIN);
  t.after(() => bridge.close());
  const url = await bridge.listen();
  function copy(pictureEvidence?: NativeRelayOptions["pictureEvidence"], onEvent?: NativeRelayOptions["onEvent"],
    onPresence?: NativeRelayOptions["onPresence"]) {
    const sessionOptions = { actor: "writer", sanitize: (text: unknown) => typeof text === "string" ? text : "" };
    const session = openNativeSession(EMPTY_COPY, sessionOptions);
    session.subscribe(() => signals.notify());
    const events: NativeRelayEvent[] = [];
    const relay = openFormat4Relay(session, {
      url, name: NAME, token, sessionOptions, ...pictureEvidence && { pictureEvidence }, ...onPresence && { onPresence },
      onEvent(event) { events.push(event); onEvent?.(event); signals.notify(); }
    });
    t.after(relay.close);
    return { session, relay, events };
  }
  return { kit, run, port, token, signals, bridge, copy, url };
}

test("a held key with presence stays within the default message limit and confirms only after the last edit",
  { timeout: 20_000 }, async t => {
    const { signals, bridge, port, token, copy } = await fixture(t);
    let barriers = 0;
    let holding = false;
    const held: (() => void)[] = [];
    bridge.configure = link => {
      link.upload = (frame, forward) => {
        if (requestId(frame, DURABILITY_BARRIER)) barriers++;
        forward();
      };
      link.download = (frame, forward) => {
        if (holding && requestId(frame, DURABLE_ACK)) held.push(forward);
        else forward();
      };
    };
    const { session, relay, events } = copy(undefined, undefined, () => {});
    await signals.until(() => relay.status().serverSaved || undefined);

    const text = session.ydoc.getText("held-key");
    const before = barriers;
    const started = performance.now();
    for (let index = 0; index < 96; index++) {
      if (index === 95) holding = true;
      text.insert(index, "x");
      relay.publishPresence({ name: "writer", color: "#e06c75", view: index % 2 ? "split" : "writer",
        beat: "R", side: "audioText", caret: null });
      while (performance.now() < started + (index + 1) * 32) await new Promise(resolve => setImmediate(resolve));
      assert.equal(relay.status().connected, true);
    }
    const seconds = (performance.now() - started) / 1000;
    assert.ok(barriers - before <= Math.ceil(seconds * 5) + 1, `${barriers - before} barriers in ${seconds}s`);
    assert.equal(relay.status().serverSaved, false);
    await signals.until(() => held[0]);
    assert.equal(relay.status().serverSaved, false);
    holding = false;
    for (const forward of held) forward();
    await signals.until(() => relay.status().serverSaved || undefined);
    assert.equal(events.some(event => event.kind === "temporary-refusal"), false);
    assert.equal(bridge.links.length, 1);
    const peer = await journalProbe(t, port, token);
    await peer.load();
    assert.equal(peer.doc.getText("held-key").toString(), "x".repeat(96));
  });

test("a document-level reset clears the adapter and collaboration owner receipt on the open socket", { timeout: 4000 }, async t => {
  const { signals, bridge, copy } = await fixture(t);
  const owner = createCollaborationState();
  owner.enter();
  const { relay } = copy(undefined, event => {
    if (event.kind === "status") owner.setRelay(event.status);
  });
  await signals.until(() => owner.snapshot().relay.serverSaved || undefined);
  const link = bridge.links[0];
  assert.ok(link);
  link.deliver(controlFrame(MessageType.CLOSE, encoder => writeVarString(encoder, "Reset Connection")));
  await signals.until(() => !owner.snapshot().relay.serverSaved || undefined);
  assert.equal(relay.status().serverSaved, false);
  assert.equal(relay.status().connected, true);
  assert.equal(owner.snapshot().relay.connected, true);
  assert.equal(bridge.links.length, 1);
  assert.equal(link.closed, false);
});

test("an unanswered barrier recovers when a peer supplies the missing predecessor", { timeout: 5000 }, async t => {
  const { port, token, signals, bridge, copy } = await fixture(t);
  const requests: string[] = [];
  const receipts: string[] = [];
  let dropNext = false;
  let predecessor: Uint8Array | undefined;
  bridge.configure = link => {
    link.upload = (frame, forward) => {
      if (dropNext && relayFrameType(frame) === messageYjsUpdate) {
        dropNext = false;
        const decoder = createDecoder(frame);
        readVarString(decoder);
        readVarUint(decoder);
        readVarUint(decoder);
        predecessor = readVarUint8Array(decoder);
        link.deliver(controlFrame(MessageType.SyncStatus, encoder => writeVarUint(encoder, 1)));
        return;
      }
      const id = requestId(frame, DURABILITY_BARRIER);
      if (id) requests.push(id);
      forward();
    };
    link.download = (frame, forward) => {
      const id = requestId(frame, DURABLE_ACK);
      if (id) receipts.push(id);
      forward();
    };
  };
  const { session, relay } = copy();
  await signals.until(() => relay.status().serverSaved || undefined);
  const text = session.ydoc.getText("receipt-predecessor");
  dropNext = true;
  text.insert(0, "first");
  const missing = await signals.until(() => predecessor);
  text.insert(5, " second");
  const unanswered = await signals.until(() => requests[1]);
  const peer = await journalProbe(t, port, token);
  peer.barrier("before-predecessor");
  await peer.load();
  assert.equal(peer.confirmed("before-predecessor"), false);
  assert.equal(receipts.includes(unanswered), false);
  assert.equal(relay.status().serverSaved, false);
  const revision = session.revision();
  peer.update(missing);
  await signals.until(() => relay.status().serverSaved || undefined);
  await peer.load();
  assert.equal(peer.doc.getText("receipt-predecessor").toString(), "first second");
  assert.equal(session.revision(), revision);
  assert.equal(bridge.links.length, 1);
  assert.equal(requests.length, 3);
  assert.equal(receipts.at(-1), requests.at(-1));
});

test("an earlier receipt confirms the generation while peer edits keep barriers overlapping", { timeout: 8000 }, async t => {
  const { kit, port, signals, bridge, copy } = await fixture(t);
  const held: (() => void)[] = [];
  let holdReceipts = false;
  bridge.configure = link => {
    link.download = (frame, forward) => {
      if (holdReceipts && requestId(frame, DURABLE_ACK)) held.push(forward);
      else forward();
    };
  };
  const peer = kit.copy(port);
  const { session, relay } = copy();
  await signals.until(() => relay.status().serverSaved || undefined);
  await kit.until(() => peer.relay.status().serverSaved || undefined);
  holdReceipts = true;
  session.ydoc.getMap("local-receipt").set("edit", true);
  const earlier = await signals.until(() => held[0]);
  const peerEdits = peer.session.ydoc.getMap("overlapping-receipts");
  peerEdits.set("count", 1);
  await signals.until(() => held[1]);
  peerEdits.set("count", 2);
  await signals.until(() => held[2]);
  assert.equal(relay.status().serverSaved, false);

  earlier();
  peerEdits.set("count", 3);
  await signals.until(() => session.ydoc.getMap("overlapping-receipts").get("count") === 3 || undefined);
  assert.equal(relay.status().serverSaved, true);
  assert.equal(bridge.links.length, 1);
});

test("durable smoke traffic reaches the invitation limit before the deliberate rate-limit burst", { timeout: 8000 }, async t => {
  const kit = serverHarness(t);
  kit.seed();
  const port = await kit.launch({
    SPLITPAGE_MAX_CONNECTIONS: "4",
    SPLITPAGE_MAX_CONNECTIONS_PER_INVITATION: "2",
    SPLITPAGE_MAX_MESSAGES_PER_SECOND: "8"
  }).port();
  const first = kit.copy(port);
  const second = kit.copy(port);
  const refusal = (copy: typeof first, reason: string) =>
    copy.events.some(event => event.kind === "temporary-refusal" && event.reason === reason);
  await kit.until(() => first.relay.status().serverSaved && second.relay.status().serverSaved || undefined);
  const anchor = first.session.commands.anchorText({ beat: "R", cell: "narration" }, 4);
  assert.equal(anchor.kind, "anchored");
  assert.equal(first.session.commands.typeText(anchor.range, " container", {}).kind, "written");
  await kit.until(() => first.relay.status().serverSaved || refusal(first, "rate-limited") || undefined);
  assert.equal(refusal(first, "rate-limited"), false, "the ordinary edit and its receipt must fit the rate limit");
  await kit.until(() => second.text() === "word container" || undefined);

  const third = kit.copy(port);
  await kit.until(() => refusal(third, "too-many-connections") || undefined);
  third.close();

  for (let index = 0; index < 12; index++) first.session.ydoc.getArray("smoke-burst").push([index]);
  await kit.until(() => refusal(first, "rate-limited") || undefined);
});

test("reconnect covers saved, sent without receipt, and never-sent updates with a fresh barrier", { timeout: 15_000 }, async t => {
  const { kit, run, token, signals, bridge, copy } = await fixture(t);
  const requests: string[] = [];
  const held: { id: string; forward: () => void }[] = [];
  let hold = false;
  bridge.configure = link => {
    link.upload = (frame, forward) => {
      const id = requestId(frame, DURABILITY_BARRIER);
      if (id) requests.push(id);
      forward();
    };
    link.download = (frame, forward) => {
      const id = requestId(frame, DURABLE_ACK);
      if (id && hold) held.push({ id, forward });
      else forward();
    };
  };
  const { session, relay } = copy();
  assert.equal(session.pendingEdits, null);
  await signals.until(() => relay.status().serverSaved || undefined);
  const text = session.ydoc.getText("receipt-fixture");
  text.insert(0, "saved");
  assert.equal(relay.status().serverSaved, false);
  await signals.until(() => relay.status().serverSaved || undefined);
  hold = true;
  text.insert(5, " sent");
  const prior = await signals.until(() => held[0]);
  assert.equal(relay.status().serverSaved, false);
  const first = bridge.links[0];
  assert.ok(first);
  first.cut();
  await signals.until(() => !relay.status().connected || undefined);
  text.insert(10, " offline");
  const current = await signals.until(() => held[1]);
  assert.equal(relay.status().serverSaved, false);
  assert.notEqual(current.id, prior.id);
  prior.forward();
  current.forward();
  await signals.until(() => relay.status().serverSaved || undefined);
  assert.deepEqual(requests.slice(2), [prior.id, current.id]);
  assert.equal(new Set(requests).size, 4);
  assert.deepEqual(first.sent.filter(type => type === messageYjsUpdate), [messageYjsUpdate, messageYjsUpdate]);
  assert.deepEqual(bridge.links[1]?.sent, [messageYjsSyncStep1, messageYjsSyncStep2]);

  relay.close();
  await run.stop("kill");
  const recovered = await journalProbe(t, await kit.launch().port(), token);
  assert.equal(recovered.doc.getText("receipt-fixture").toString(), "saved sent offline");
});

test("a delete-only update and a duplicate send each wait for their covering receipt", { timeout: 15_000 }, async t => {
  const { signals, bridge, copy } = await fixture(t);
  const send = StateFirstProvider.prototype.send;
  let duplicate = false;
  t.mock.method(StateFirstProvider.prototype, "send", function (this: StateFirstProvider, ...args: Parameters<StateFirstProvider["send"]>) {
    send.apply(this, args);
    if (duplicate && args[1]?.update instanceof Uint8Array) send.apply(this, args);
  });
  const receipts: (() => void)[] = [];
  let hold = false;
  let duplicateStatus: (() => void) | undefined;
  let statuses = 0;
  const updates: Buffer[] = [];
  bridge.configure = link => {
    link.upload = (frame, forward) => {
      if (relayFrameType(frame) === messageYjsUpdate) updates.push(frame);
      forward();
    };
    link.download = (frame, forward) => {
      if (duplicate && frameType(frame) === MessageType.SyncStatus && ++statuses === 2) duplicateStatus = forward;
      else if (hold && requestId(frame, DURABLE_ACK)) receipts.push(forward);
      else forward();
    };
  };
  const { session, relay } = copy();
  await signals.until(() => relay.status().serverSaved || undefined);
  const text = session.ydoc.getText("receipt-fixture");
  text.insert(0, "delete me");
  await signals.until(() => relay.status().serverSaved || undefined);
  hold = true;
  let deletion: Uint8Array | undefined;
  session.ydoc.once("update", update => { deletion = update; });
  text.delete(0, 9);
  assert.ok(deletion);
  assert.equal(Y.decodeUpdate(deletion).structs.length, 0);
  const oldReceipt = await signals.until(() => receipts[0]);
  assert.equal(relay.status().serverSaved, false);
  duplicate = true;
  text.insert(0, "duplicate");
  const finishDuplicate = await signals.until(() => duplicateStatus);
  assert.deepEqual(updates[2], updates[3]);
  assert.equal(receipts.length, 1);
  oldReceipt();
  finishDuplicate();
  const latest = await signals.until(() => receipts[1]);
  assert.equal(relay.status().serverSaved, false);
  latest();
  await signals.until(() => relay.status().serverSaved || undefined);
});

test("a storage refusal keeps the socket open and requires a fresh connection and barrier", { timeout: 15_000 }, async t => {
  const { kit, signals, bridge, copy } = await fixture(t);
  let statuses = 0;
  bridge.configure = link => {
    link.download = (frame, forward) => {
      if (frameType(frame) === MessageType.SyncStatus) statuses++;
      forward();
    };
  };
  const { session, relay, events } = copy();
  await signals.until(() => relay.status().serverSaved || undefined);
  using db = openWriter(kit.directory);
  db.exec("CREATE TRIGGER refuse_receipt BEFORE INSERT ON update_journal BEGIN SELECT RAISE(ABORT, 'receipt test'); END");
  const text = session.ydoc.getText("receipt-fixture");
  text.insert(0, "retry");
  await signals.until(() => events.some(event => event.kind === "temporary-refusal" && event.reason === STORAGE_UNAVAILABLE) || undefined);
  assert.equal(relay.status().serverSaved, false);
  assert.equal(relay.status().connected, true);
  assert.equal(bridge.links[0]?.closed, false);
  db.exec("DROP TRIGGER refuse_receipt");
  const independent = new Y.Doc();
  independent.getMap("other-fixture").set("later", true);
  Y.applyUpdate(session.ydoc, Y.encodeStateAsUpdate(independent));
  independent.destroy();
  await signals.until(() => statuses === 3 || undefined);
  assert.equal(relay.status().serverSaved, false);
  const held: (() => void)[] = [];
  bridge.configure = link => {
    link.download = (frame, forward) => {
      if (requestId(frame, DURABLE_ACK)) held.push(forward);
      else forward();
    };
  };
  bridge.links[0]?.cut();
  const finish = await signals.until(() => held[0]);
  assert.equal(relay.status().serverSaved, false);
  finish();
  await signals.until(() => relay.status().serverSaved || undefined);
});

for (const mode of ["live", "reopened"] as const) {
  test(`a refused ${mode} write resyncs before a later confirmation can retire pending edits`, { timeout: 15_000 }, async t => {
    const state = sharedSeed(structureScript({ A: "alpha", B: "beta", C: "gamma" }));
    const { kit, token, signals, bridge, copy, url } = await fixture(t, directory => {
      using db = openWriter(directory);
      db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(state, NAME);
    });
    const peer = copy();
    await signals.until(() => peer.relay.status().serverSaved || undefined);
    const sessionOptions = { ...STORE_OPTIONS, noticeJournal: true as const };
    let writer = openNativeSession({ kind: "state", state }, sessionOptions);
    if (mode === "reopened") {
      typeAt(writer, 0, "first ");
      const journal = writer.pendingEdits?.data();
      assert.ok(journal);
      const saved = writer.encodeState();
      writer.close();
      writer = openNativeSession({ kind: "state", state: saved }, { ...STORE_OPTIONS, noticeJournal: journal });
    }
    const pending = () => writer.pendingEdits?.data().entries.map(entry => entry.id);
    const reviews: string[][] = [];
    const beforeRelease: (string[] | undefined)[] = [];
    const held: (() => void)[] = [];
    const replies: number[] = [];
    let holding = false;
    bridge.configure = link => {
      link.download = (frame, forward) => {
        if (stateless(frame) === STORAGE_UNAVAILABLE) holding = true;
        if (holding && frameType(frame) === MessageType.SyncStatus) {
          const decoder = createDecoder(frame);
          readVarString(decoder);
          readVarUint(decoder);
          replies.push(readVarUint(decoder));
        }
        if (holding) held.push(forward);
        else forward();
      };
    };
    using db = openWriter(kit.directory);
    const fail = () => db.exec("CREATE TRIGGER refuse BEFORE INSERT ON update_journal BEGIN SELECT RAISE(ABORT, 'test'); END");
    if (mode === "reopened") fail();
    const relay = openFormat4Relay(writer, {
      url, name: NAME, token, sessionOptions,
      onEvent(event) {
        if (event.kind === "synced") {
          beforeRelease.push(pending());
          reviews.push(writer.offlineNotice("returning").map(clash => clash.id));
          relay.releaseOfflineGate();
        }
        signals.notify();
      }
    });
    t.after(relay.close);
    if (mode === "live") {
      await signals.until(() => relay.status().serverSaved || undefined);
      fail();
      typeAt(writer, 0, "first ");
    }
    await signals.until(() => replies.length === 1 || undefined);
    db.exec("DROP TRIGGER refuse");
    typeAt(writer, 0, "later ", "B");
    await signals.until(() => replies.length === 2 || undefined);
    assert.deepEqual(replies, [0, 1]);
    assert.equal(peer.session.document().rows[0]?.audioText, "alpha");
    if (mode === "reopened") {
      await signals.until(() => peer.session.document().rows[1]?.audioText === "later beta" || undefined);
    } else {
      assert.equal(peer.session.document().rows[1]?.audioText, "beta");
    }
    holding = false;
    for (const forward of held) forward();
    await signals.until(() => relay.status().pendingChangeCount === 1 && reviews.length === 1 || undefined);
    assert.equal(relay.status().serverSaved, false);
    assert.deepEqual(pending(), ["A", "B"]);
    const retryReplies: (() => void)[] = [];
    bridge.configure = link => {
      link.download = (frame, forward) => {
        if (frameType(frame) === MessageType.SyncStatus) retryReplies.push(forward);
        else forward();
      };
    };
    const acceptRetry = await signals.until(() => retryReplies[0]);
    typeAt(writer, 0, "during ", "C");
    acceptRetry();
    const acceptLater = await signals.until(() => reviews.length === 2 ? retryReplies[1] : undefined);
    assert.deepEqual(beforeRelease[1], ["A", "B", "C"]);
    assert.deepEqual(pending(), ["C"]);
    assert.equal(relay.status().serverSaved, false);
    bridge.configure = () => {};
    acceptLater();
    await signals.until(() => relay.status().serverSaved && peer.session.document().rows[0]?.audioText === "first alpha" || undefined);
    assert.equal(relay.session(), writer);
    assert.equal(relay.status().pendingChangeCount, 0);
    assert.deepEqual(pending(), []);
    assert.equal(peer.session.document().rows[1]?.audioText, "later beta");
    await signals.until(() => peer.session.document().rows[2]?.audioText === "during gamma" || undefined);
    assert.deepEqual(peer.session.document().rows, writer.document().rows);
    assert.equal(peer.session.commands.removeRows(["B"]).kind, "written");
    await signals.until(() => peer.relay.status().serverSaved || undefined);
    bridge.links[2]?.cut();
    await signals.until(() => reviews.length === 3 && relay.status().serverSaved || undefined);
    assert.deepEqual(reviews, [[], [], []]);
    assert.deepEqual(peer.session.document().rows, writer.document().rows);
  });
}

test("persistent append failures back off across providers until a fresh barrier succeeds", { timeout: 15_000 }, async t => {
  const { kit, signals, bridge, copy } = await fixture(t);
  const failures: number[] = [];
  const { session, relay } = copy(undefined, event => {
    if (event.kind === "temporary-refusal" && event.reason === STORAGE_UNAVAILABLE) failures.push(performance.now());
  });
  await signals.until(() => relay.status().serverSaved || undefined);
  using db = openWriter(kit.directory);
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON update_journal BEGIN SELECT RAISE(ABORT, 'test'); END");
  session.ydoc.getText("receipt-fixture").insert(0, "retry");
  await signals.until(() => failures.length === 3 || undefined);
  const [first, second, third] = failures;
  assert.ok(first !== undefined && second !== undefined && third !== undefined);
  assert.ok(second - first >= 450 && third - second >= 950);
  assert.equal(bridge.links.length, 3);
  assert.equal(relay.status().serverSaved, false);
  db.exec("DROP TRIGGER refuse");
  await signals.until(() => relay.status().serverSaved || undefined);
  assert.equal(bridge.links.length, 4);
  assert.equal(relay.status().pendingChangeCount, 0);
});

test("a pending storage retry cannot replace a new viewer credential", { timeout: 10_000 }, async t => {
  const { kit, signals, bridge, copy } = await fixture(t);
  const { session, relay, events } = copy();
  await signals.until(() => relay.status().serverSaved || undefined);
  using db = openWriter(kit.directory);
  const viewer = scriptAccess(db).issue(NAME, "viewer", "viewer");
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON update_journal BEGIN SELECT RAISE(ABORT, 'test'); END");
  session.ydoc.getText("receipt-fixture").insert(0, "local");
  await signals.until(() => events.some(event => event.kind === "temporary-refusal" && event.reason === STORAGE_UNAVAILABLE) || undefined);
  db.exec("DROP TRIGGER refuse");
  relay.reconnectWithToken(viewer.token, true);
  await signals.until(() => relay.status().firstSyncDone || undefined);
  await new Promise(resolve => setTimeout(resolve, 750));
  assert.equal(bridge.links.length, 2);
  assert.equal(bridge.links[1]?.sent.includes(messageYjsSyncStep2), false);
  assert.equal(relay.status().serverSaved, false);
  assert.equal(session.ydoc.getText("receipt-fixture").toString(), "local");
});

test("a client on a quarantined script can sync without a durability receipt", { timeout: 15_000 }, async t => {
  const { signals, bridge, copy } = await fixture(t, directory => {
    using db = openWriter(directory);
    db.prepare("INSERT INTO update_quarantine VALUES (?, 1, ?, 1, NULL, 0, 'uncovered', 2, NULL)")
      .run(NAME, Uint8Array.of(0, 0));
  });
  const received: string[] = [];
  bridge.configure = link => {
    link.download = (frame, forward) => {
      const payload = stateless(frame);
      if (payload) received.push(payload);
      forward();
    };
  };
  const { session, relay } = copy();
  await signals.until(() => relay.status().firstSyncDone || undefined);
  session.ydoc.getText("receipt-fixture").insert(0, "editable");
  await signals.until(() => relay.status().pendingChangeCount === 0 || undefined);
  assert.equal(received.includes(DURABLE_ACKS), false);
  assert.equal(relay.status().serverSaved, false);
});

test("clients and relays can sync across the capability announcement boundary", { timeout: 15_000 }, async t => {
  const { signals, bridge, copy, port, token } = await fixture(t);
  let suppressed = 0, barriers = 0;
  bridge.configure = link => {
    link.download = (frame, forward) => {
      if (stateless(frame) === DURABLE_ACKS) suppressed++;
      else forward();
    };
    link.upload = (frame, forward) => {
      if (requestId(frame, DURABILITY_BARRIER)) barriers++;
      forward();
    };
  };
  const { session, relay } = copy();
  const legacy = new HocuspocusProvider({
    url: `ws://127.0.0.1:${port}?${RELAY_QUERY}`, name: NAME, token,
    onSynced() { signals.notify(); }
  });
  t.after(() => { legacy.destroy(); legacy.document.destroy(); });
  const legacyText = legacy.document.getText("receipt-fixture");
  legacyText.observe(() => signals.notify());
  await signals.until(() => legacy.synced && relay.status().firstSyncDone || undefined);
  const modernText = session.ydoc.getText("receipt-fixture");
  modernText.insert(0, "modern");
  await signals.until(() => legacyText.toString() === "modern" || undefined);
  legacyText.insert(6, " legacy");
  await signals.until(() => modernText.toString() === "modern legacy" || undefined);
  assert.equal(suppressed, 1);
  assert.equal(barriers, 0);
  assert.equal(relay.status().serverSaved, false);
});

test("a required picture refused with HTTP 413 blocks serverSaved after the document receipt and after reconnect", { timeout: 15_000 }, async t => {
  const used = makePng("already in the script");
  const usedPicture = imageRecordOf(used.bytes);
  assert.ok(usedPicture);
  const { kit, port, token, bridge, signals, copy } = await fixture(t, directory => {
    using db = openWriter(directory);
    db.prepare("UPDATE documents SET state = ? WHERE name = ?").run(sharedSeed(migrateRows({
      schema: 2, title: "Pictures", rows: [{ id: "R", audioText: "word" }, { id: "P", audioText: "full", imageRef: usedPicture }]
    })), NAME);
  });
  const recordUsedSize = (size: number) => {
    using db = openWriter(kit.directory);
    const changed = db.prepare("UPDATE script_pictures SET bytes = ? WHERE script = ? AND sha = ?").run(size, NAME, used.sha);
    assert.equal(changed.changes, 1);
  };
  const bytes = png;
  const picture = imageRecordOf(bytes);
  assert.ok(picture);
  const store = createBlobStore({
    preferred: null, fallback: createMemoryBlobBackend, objectUrl: () => "",
    revokeObjectUrl() {}, later: queueMicrotask, warn() {}
  });
  store.setBackend({ ...createMemoryBlobBackend(), persistent: true });
  store.intern(bytes);
  store.intern(used.bytes);
  assert.deepEqual(await store.persist([picture.sha256, used.sha]), []);
  const uploads: number[] = [];
  const http = sharedPictureHttp(`http://127.0.0.1:${port}`, NAME, token, async (url, init) => {
    const response = await fetch(url, init);
    if (init?.method === "PUT" && String(url).endsWith(picture.sha256)) uploads.push(response.status);
    signals.notify();
    return response;
  });
  let refresh = () => {};
  let pictures: ReturnType<typeof startSharedPictures> | undefined;
  t.after(() => pictures?.stop());
  let receipts = 0;
  const receive = StateFirstProvider.prototype.onMessage;
  t.mock.method(StateFirstProvider.prototype, "onMessage", function (this: StateFirstProvider, event: MessageEvent) {
    receive.call(this, event);
    if (!requestId(Buffer.from(event.data as ArrayBuffer), DURABLE_ACK)) return;
    receipts++;
    signals.notify();
  });
  const { session, relay, events } = copy({
    reconnect(target) {
      pictures?.stop();
      const references = target.pictureReferences().tracked;
      pictures = startSharedPictures(http, store, () => { refresh(); signals.notify(); },
        undefined, undefined, false, undefined, references);
      pictures.track(references);
    },
    confirmed: target => pictures?.confirmedOnRelay(target.pictureReferences().required) === true
  });
  refresh = relay.refreshPictures;
  await signals.until(() => relay.status().firstSyncDone && session.pictureReferences().required.includes(used.sha) || undefined);
  pictures?.track(session.pictureReferences().tracked);
  await signals.until(() => events.some(event => event.kind === "status" && event.status.serverSaved) || undefined);
  recordUsedSize(200 * 1024 * 1024);
  const eventStart = events.length;
  const row = session.document().rows[0];
  assert.ok(row);
  assert.equal(session.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");
  assert.deepEqual(session.pictureReferences().required.sort(), [picture.sha256, used.sha].sort());
  pictures?.track(session.pictureReferences().tracked);
  const settled = (attempt: number) => signals.until(() =>
    uploads.length === attempt && receipts === attempt + 1 && pictures?.counts().uploading === 0 || undefined);
  await settled(1);
  assert.deepEqual(uploads, [413]);
  assert.equal(relay.status().serverSaved, false);
  bridge.links[0]?.cut();
  await settled(2);
  assert.deepEqual(uploads, [413, 413]);
  assert.equal(relay.status().serverSaved, false);
  const published = events.slice(eventStart).filter(event => event.kind === "status").map(event => event.status);
  assert.equal(published.some(status => status.serverSaved), false, JSON.stringify(published));

  recordUsedSize(used.bytes.length);
  bridge.links[1]?.cut();
  await settled(3);
  await signals.until(() => relay.status().serverSaved || undefined);
  assert.deepEqual(uploads, [413, 413, 201]);
});
