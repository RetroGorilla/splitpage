import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { zstdDecompressSync } from "node:zlib";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import { upgradeRelayScript } from "../../../../collab-server/format4.ts";
import { historyStorage } from "../../../../collab-server/history-storage.ts";
import { openWriter } from "../../../../collab-server/storage.ts";
import { updateJournal } from "../../../../collab-server/update-journal.ts";
import { documentToFormat4, upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { joinFormat4Relay, openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import type { HistoryWorkerRequest, HistoryWorkerReply } from "../../../../src/adapters/collab/native/history-worker-entry.ts";
import { cells } from "../native/helpers.ts";
import { open, seed, anchor, written } from "../native/restore-harness.ts";
import { NAME, serverHarness, storedState } from "../native/server-harness.ts";

after(() => { dom.window.close(); });
const sessionOptions = { actor: "Ann", sanitize: (v: unknown) => String(v) };
const timeout = 25_000;

function settings(port: number, name: string, token: string) {
  let ready!: () => void, reject!: (reason: string) => void;
  const synced = new Promise<void>(resolve => { ready = resolve; });
  const refused = new Promise<string>(resolve => { reject = resolve; });
  return { synced, refused,
    options: { name, url: "ws://127.0.0.1:" + port, token, sessionOptions,
      onEvent(event: { kind: string; reason?: string }) {
        if (event.kind === "synced" || event.kind === "status" && "status" in event &&
            (event.status as { firstSyncDone: boolean }).firstSyncDone) ready();
        if (event.kind === "authentication-failed") reject(event.reason ?? "");
      } } };
}

test("new Format 4 scripts accept their own generation and refuse missing, duplicate, stale and mixed IDs", { timeout }, async t => {
  const kit = serverHarness(t), run = kit.launch(), port = await run.port();
  const old = open(seed());
  t.after(old.close);
  const state = documentToFormat4(old.document(), cells);
  const { owner, scriptId } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner);
  const a = settings(port, scriptId, owner.token);
  const fresh = await joinFormat4Relay(a.options, undefined, t.signal);
  assert.equal(fresh.kind, "joined");
  t.after(fresh.relay.close);
  await a.synced;
  const s = fresh.relay.session();
  const generation = s.ydoc.getMap("meta").get("generation");
  assert.equal(typeof generation, "string");
  const wrong = openFormat4LiveSession({ kind: "state", state: documentToFormat4(old.document(), cells) }, sessionOptions);
  const b = settings(port, scriptId, owner.token), stale = openFormat4Relay(wrong, b.options);
  t.after(stale.close);
  assert.equal(await b.refused, "unsupported-version");
  assert.equal(stale.status().firstSyncDone, false);
  for (const query of ["gallery=4", "gallery=4&generation=" + generation + "&generation=" + generation,
    "gallery=read&generation=" + generation, "gallery=4&generation=" + generation + "&joins=" + generation,
    "gallery=3&joins=" + randomUUID(), "gallery=1", "gallery=2"]) {
    const document = new Y.Doc();
    let refuse!: (reason: string) => void;
    const failed = new Promise<string>(resolve => { refuse = resolve; });
    const provider: HocuspocusProvider = new HocuspocusProvider({ document, name: scriptId, token: owner.token, awareness: null,
      url: a.options.url + "?wire=1&schema=" + COLLABORATION_SCHEMA + "&" + query,
      onAuthenticationFailed: ({ reason }) => refuse(reason) });
    try {
      assert.equal(await failed, /^gallery=[123]/.test(query) ? "format4-upgrade" : "unsupported-version");
      assert.equal(provider.synced, false);
      assert.equal(Y.encodeStateAsUpdate(document).length, 2);
    } finally { provider.destroy(); document.destroy(); }
  }
  assert.deepEqual(storedState(kit.directory, scriptId), state);
  const bPeer = settings(port, scriptId, owner.token);
  const peer = await joinFormat4Relay(bPeer.options, undefined, t.signal);
  assert.equal(peer.kind, "joined");
  t.after(peer.relay.close);
  await bPeer.synced;
  const end = s.commands.anchorText({ beat: "A", cell: "narration" }, 5);
  assert.equal(end.kind, "anchored");
  written(s.commands.typeText(end.range, "!", {}));
  await kit.until(() => peer.relay.session().narrationHtml("A") === "alpha!" || undefined);
  // why: a later receipt raises no relay process event, so waiting on the harness alone can sleep through it
  while (!fresh.relay.status().serverSaved) await delay(10, undefined, { signal: t.signal });
  fresh.relay.close();
  peer.relay.close();
  await run.stop("clean");
  const saved = openFormat4LiveSession({ kind: "state", state: storedState(kit.directory, scriptId) }, sessionOptions);
  t.after(saved.close);
  assert.equal(saved.narrationHtml("A"), "alpha!");
  assert.equal(saved.ydoc.getMap("meta").get("generation"), generation);
});

test("writer lock upgrades once after journal replay and every old format remains readable in history", { timeout }, async t => {
  const kit = serverHarness(t), { token } = kit.provision(NAME);
  const first = seed(), second = convertGalleryHead(first, []).state, third = convertJoinHead(second).state;
  const old = open(third);
  t.after(old.close);
  written(old.commands.typeText(anchor(old, 0), "Journal ", {}));
  {
    using db = openWriter(kit.directory);
    const journal = updateJournal(db), history = historyStorage(db, journal);
    for (const state of [first, second, third]) {
      const doc = new Y.Doc({ gc: false });
      Y.applyUpdate(doc, state);
      history.store(NAME, doc, state, undefined, false, 0);
      doc.destroy();
    }
    journal.append(NAME, old.encodeState(), "Ann", true, 0);
  }
  let count = 0;
  const upgrade = () => upgradeRelayScript(kit.directory, NAME, head => {
    count++;
    return upgradeNativeToFormat4(head);
  });
  const result = upgrade(), state = storedState(kit.directory);
  assert.equal(result.kind, "upgraded");
  assert.deepEqual(upgrade(), { kind: "current", generation: result.generation });
  assert.equal(count, 1);
  assert.deepEqual(storedState(kit.directory), state);
  const replies: HistoryWorkerReply[] = [];
  Reflect.set(globalThis, "postMessage", (reply: HistoryWorkerReply) => replies.push(reply));
  t.after(() => { Reflect.deleteProperty(globalThis, "postMessage"); Reflect.deleteProperty(globalThis, "onmessage"); });
  await import("../../../../src/adapters/collab/native/history-worker-entry.ts");
  const preview = Reflect.get(globalThis, "onmessage") as (event: { data: HistoryWorkerRequest }) => void;
  {
    using db = openWriter(kit.directory);
    const history = historyStorage(db, updateJournal(db));
    for (const sequence of [1, 2, 3, 4, 5]) {
      const bytes = history.read(NAME, sequence);
      assert.ok(bytes);
      preview({ data: { kind: "snapshot", marker: zstdDecompressSync(bytes), base: state } });
      const reply = replies.pop();
      assert.equal(reply?.kind, "opened");
      assert.equal(reply.projection.beforeUpgrade, sequence < 5);
      assert.equal(reply.projection.state.rows[0]?.audioText, sequence >= 4 ? "Journal alpha" : "alpha");
    }
  }
  const run = kit.launch(), port = await run.port();
  assert.throws(upgrade, /Another relay already owns this data directory/);
  for (const device of [first, second, third]) {
    const a = settings(port, NAME, token);
    const joined = await joinFormat4Relay(a.options, device, t.signal);
    assert.equal(joined.kind, "covered");
    await a.synced;
    const s = joined.relay.session();
    assert.equal(s.narrationHtml("A"), "Journal alpha");
    assert.equal(s.ydoc.getMap("meta").get("generation"), result.generation);
    assert.equal(s.commands.undo().kind, "unchanged");
    joined.relay.close();
  }
  await run.stop("clean");
  assert.deepEqual(upgrade(), { kind: "current", generation: result.generation });
  assert.equal(count, 1);
});

test("divergent and invalid return paths keep device bytes and never publish to the new generation", { timeout }, async t => {
  const kit = serverHarness(t), { token } = kit.provision(NAME);
  const first = seed(), second = convertGalleryHead(first, []).state, third = convertJoinHead(second).state;
  {
    using db = openWriter(kit.directory);
    db.prepare("INSERT INTO documents(name,state) VALUES (?,?)").run(NAME, third);
  }
  upgradeRelayScript(kit.directory, NAME, upgradeNativeToFormat4);
  const before = storedState(kit.directory), port = await kit.launch().port();
  const { options } = settings(port, NAME, token);
  const files: string[] = [];
  const saveJoinRecovery = async (file: string) => { files.push(file); return true; };
  for (const source of [first, second, third]) {
    const old = open(source);
    written(old.commands.typeText(anchor(old, 0), "Private ", {}));
    const bytes = old.encodeState();
    old.close();
    const result = await joinFormat4Relay({ ...options, saveJoinRecovery }, bytes, t.signal);
    assert.equal(result.kind, "recovery");
    assert.equal(result.saved, true);
    assert.deepEqual(result.original, bytes);
    assert.match(result.file, /Private alpha/);
    assert.equal(Object.hasOwn(JSON.parse(result.file) as Record<string, unknown>, "docId"), false);
    const failed = await joinFormat4Relay({ ...options, saveJoinRecovery: async () => false }, bytes, t.signal);
    assert.equal(failed.kind, "recovery");
    assert.equal(failed.saved, false);
    assert.deepEqual(failed.original, bytes);
  }
  for (const device of [seed({ docId: "other" }), Uint8Array.of(9, 4, 8), new Uint8Array()]) {
    const copy = device.slice();
    const result = await joinFormat4Relay({ ...options, saveJoinRecovery }, device, t.signal);
    assert.equal(result.kind, "invalid");
    assert.deepEqual(result.original, copy);
    assert.deepEqual(device, copy);
  }
  assert.equal(files.length, 3);
  assert.deepEqual(storedState(kit.directory), before);
});
