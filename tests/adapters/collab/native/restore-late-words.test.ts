import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Y from "yjs";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { openWriter } from "../../../../collab-server/storage.ts";
import { createCollaborationState } from "../../../../src/application/collaboration/state.ts";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { cells } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "w", sanitize: (html: unknown) => BODY_PORTS.sanitize(String(html)), noticeJournal: true as const };

async function room(t: TestContext) {
  const kit = serverHarness(t, 55_000);
  const run = kit.launch();
  const port = await run.port();
  const source = migrateRows({ schema: 5, title: "T", docId: "d" + "1".repeat(32),
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "bravo" }] });
  const state = documentToFormat4(source, cells);
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  async function until(check: () => boolean | Promise<boolean>) {
    while (!await check()) await delay(20, undefined, { signal: t.signal });
  }

  async function writer(token: string, readOnly = false) {
    const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
    t.after(() => bridge.close());
    let held: (() => void)[] | undefined;
    bridge.configure = link => { link.upload = (_, forward) => { if (held) held.push(forward); else forward(); }; };
    const session = openFormat4LiveSession({ kind: "stored-script", state }, options);
    const told: [string, string][] = [];
    const app = createCollaborationState();
    app.enter();
    let restores = 0, synced = 0;
    const relay = openFormat4Relay(session, {
      url: await bridge.listen(), name: scriptId, token, readOnly, sessionOptions: options,
      onEvent(event) {
        if (event.kind === "status") app.setRelay(event.status);
        if (event.kind === "restored") {
          restores++;
          app.noteRestore(event.beforeSequence, event.removed);
        }
        const clashes = event.kind === "restored" ? event.removed ?? []
          : event.kind === "synced" ? relay.session().offlineNotice("returning") : [];
        for (const { id, mine } of clashes) told.push([id, mine?.narration.map(run => run.text).join("") ?? ""]);
        if (event.kind === "synced") {
          app.setOfflineClashes(clashes);
          relay.releaseOfflineGate();
          synced++;
        }
      }
    });
    t.after(relay.close);
    await until(() => relay.status().firstSyncDone);
    return {
      session, relay, told, app,
      cards: () => app.snapshot().offlineClashes.map(card =>
        [card.restore ? "restore" : "offline", card.mine?.narration.map(run => run.text).join("") ?? "", card.restored]),
      async reconnect() {
        const before = synced;
        held = undefined;
        relay.reconnectWithToken(token);
        await until(() => synced > before);
      },
      restores: () => restores,
      hold() { held = []; },
      release() {
        const waiting = held ?? [];
        held = undefined;
        waiting.forEach(forward => forward());
      },
      saved: () => until(() => relay.status().serverSaved),
      text: (beat: string) => session.document().rows.find(row => row.id === beat)?.audioText,
      type(beat: string, words: string) {
        const anchor = session.commands.anchorText({ beat, cell: "narration" }, 0, 0);
        assert.equal(anchor.kind, "anchored");
        assert.equal(session.commands.typeText(anchor.range, words, {}).kind, "written");
      },
      status(beat: string, value: string) {
        assert.equal(session.commands.setField({ kind: "beat", id: beat, field: "status" }, value).kind, "written");
      },
      erase(beat: string, length: number) {
        const anchor = session.commands.anchorText({ beat, cell: "narration" }, 0, length);
        assert.equal(anchor.kind, "anchored");
        assert.equal(session.commands.deleteText(anchor.range).kind, "written");
      }
    };
  }

  const ben = await writer(owner.token);
  const ann = await writer(guest.token);
  // why: the higher client ID wins a field both set, so the offline writer's value is the one left out
  ann.session.ydoc.clientID = 1;
  ben.session.ydoc.clientID = 2 ** 31;
  const database = openWriter(kit.directory);
  const viewing = scriptAccess(database).issue(scriptId, "viewer", "viewer");
  database.close();
  kit.redact(viewing.token);
  const viewer = await writer(viewing.token, true);
  const everyone = [ben, ann, viewer];
  const http = sharedHistoryHttp(`http://127.0.0.1:${port}`, scriptId, owner.token);
  const settled = () => until(() => everyone.every(one => one.relay.status().pendingChangeCount === 0
    && Y.equalSnapshots(Y.snapshot(one.session.ydoc), Y.snapshot(ben.session.ydoc))) && ben.relay.status().serverSaved
    && ann.relay.status().serverSaved);

  ben.type("A", "first ");
  await until(async () => (await http.list(t.signal)).cuts.length > 0);
  const version = Math.max(...(await http.list(t.signal)).cuts.map(cut => Number((cut as { sequence: number }).sequence)));
  await settled();

  return {
    ben, ann, viewer, settled,
    version,
    async beforeRestore() {
      const cuts = (await http.list(t.signal)).cuts as unknown as { sequence: number; beforeRestore?: unknown }[];
      const cut = cuts.find(one => one.beforeRestore);
      assert.ok(cut);
      return cut.sequence;
    },
    async newBeat(after: string) {
      const added = ben.session.commands.insertAdjacentBeat(after, "below");
      assert.equal(added.kind, "written");
      const id = (added as { created: string }).created;
      ben.type(id, "theirs ");
      await settled();
      return id;
    },
    async restore(during: () => void = () => {}, target = version) {
      const seen = everyone.map(one => one.restores());
      const proposal = prepareNativeHistoryRestore(await ben.relay.readHistoryBase(t.signal),
        new Uint8Array(await http.read(target, t.signal) as Uint8Array));
      during();
      assert.equal(await http.restore(target, proposal, "Ben", t.signal), "restored");
      await until(() => everyone.every((one, index) => one.restores() > (seen[index] ?? 0)));
    },
    async finish() {
      everyone.forEach(one => one.release());
      await settled();
      await delay(100);
    }
  };
}

test("a person told of words a restore removed is the one who typed them, once", { timeout: 60_000 }, async t => {
  const { ben, ann, viewer, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  assert.deepEqual(ann.told, [[newer, "late theirs "]]);
  ann.type("A", "again ");
  await finish();
  assert.equal(ann.text(newer), undefined);
  assert.equal(ben.text("A"), "again first alpha");
  assert.deepEqual(ann.told, [[newer, "late theirs "]]);
  assert.deepEqual([ben.told, viewer.told], [[], []]);
});

test("late words in a beat that survives the restore stay in the script without a notice", { timeout: 60_000 }, async t => {
  const { ben, ann, viewer, newBeat, restore, finish } = await room(t);
  await newBeat("B");
  await restore(() => { ann.hold(); ann.type("B", "late "); });
  await finish();
  assert.equal(ben.text("B"), "late bravo");
  assert.deepEqual([ben.told, ann.told, viewer.told], [[], [], []]);
});

test("each removed beat with late words is named, and the surviving one is not", { timeout: 60_000 }, async t => {
  const { ann, newBeat, restore, finish } = await room(t);
  const first = await newBeat("B"), second = await newBeat(first);
  await restore(() => { ann.hold(); ann.type(first, "one "); ann.type("A", "kept "); ann.type(second, "two "); });
  await finish();
  assert.deepEqual(ann.told, [[first, "one theirs "], [second, "two theirs "]]);
});

test("the person who restores is told of words typed while the restore was on its way", { timeout: 60_000 }, async t => {
  const { ben, ann, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ben.hold(); ben.type(newer, "late "); });
  await finish();
  assert.deepEqual(ben.told, [[newer, "late theirs "]]);
  assert.deepEqual(ann.told, []);
});

test("erasing words or typing before the restore was prepared raises no notice", { timeout: 60_000 }, async t => {
  const { ben, ann, viewer, newBeat, settled, restore, finish } = await room(t);
  const newer = await newBeat("B");
  ann.type(newer, "saved ");
  await settled();
  await restore(() => { ann.hold(); ann.erase(newer, 6); });
  await finish();
  assert.deepEqual([ben.told, ann.told, viewer.told], [[], [], []]);
});

test("a dismissed offer does not come back when the relay had not acknowledged the words", { timeout: 60_000 }, async t => {
  const { ann, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  assert.deepEqual(ann.cards(), [["restore", "late theirs ", false]]);
  ann.app.dismissOfflineClashes(true);
  await ann.reconnect();
  await finish();
  assert.deepEqual(ann.cards(), []);
});

test("an offer already put back stays one card through a reconnect", { timeout: 60_000 }, async t => {
  const { ann, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  const card = ann.app.snapshot().offlineClashes[0];
  assert.ok(card);
  ann.hold();
  assert.equal(ann.app.restoreOfflineClash(card, beat => ann.session.commands.putBack(beat).kind === "written"), true);
  await ann.reconnect();
  await finish();
  assert.deepEqual(ann.cards(), [["restore", "late theirs ", true]]);
});

test("a restore offer leaves the unanswered offline card for the same beat", { timeout: 60_000 }, async t => {
  const { ben, ann, newBeat, settled, restore, finish } = await room(t);
  const newer = await newBeat("B");
  ann.hold();
  ann.status(newer, "ready");
  ben.status(newer, "shot");
  await ben.saved();
  await ann.reconnect();
  await settled();
  const offline = ann.cards();
  assert.equal(offline.length, 1);
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  assert.deepEqual(ann.cards().map(card => card[0]), ["offline", "restore"]);
  assert.deepEqual(ann.cards()[0], offline[0]);
  await finish();
});

test("the same words lost again by a later restore are offered again", { timeout: 60_000 }, async t => {
  const { ann, newBeat, restore, beforeRestore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  ann.app.dismissOfflineClashes(true);
  await finish();
  await restore(() => {}, await beforeRestore());
  await finish();
  assert.equal(ann.text(newer), "theirs ");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  assert.deepEqual(ann.cards(), [["restore", "late theirs ", false]]);
  await finish();
});

test("an ordinary offline notice for words once offered and dismissed still shows", { timeout: 60_000 }, async t => {
  const { ben, ann, newBeat, settled, restore, beforeRestore, finish } = await room(t);
  const newer = await newBeat("B");
  await restore(() => { ann.hold(); ann.type(newer, "late "); });
  ann.app.dismissOfflineClashes(true);
  await finish();
  await restore(() => {}, await beforeRestore());
  await finish();
  ann.hold();
  ann.type(newer, "late ");
  assert.equal(ben.session.commands.removeRows([newer]).kind, "written");
  await ben.saved();
  await ann.reconnect();
  await settled();
  assert.deepEqual(ann.cards(), [["offline", "late theirs ", false]]);
});

test("words typed into the split half of a removed beat are offered", { timeout: 60_000 }, async t => {
  const { ben, ann, viewer, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  let half = "";
  await restore(() => {
    ann.hold();
    const end = ann.session.commands.anchorText({ beat: newer, cell: "narration" }, 7, 7);
    assert.equal(end.kind, "anchored");
    const split = ann.session.commands.splitRow(end.range);
    assert.equal(split.kind, "written");
    half = (split as { created: string }).created;
    ann.type(half, "late ");
  });
  assert.deepEqual(ann.cards(), [["restore", "late ", false]]);
  assert.equal(ann.app.snapshot().offlineClashes[0]?.mine?.id, half);
  await finish();
  assert.equal(ann.text(newer), undefined);
  assert.equal(ann.text(half), "");
  assert.deepEqual([ben.cards(), viewer.cards()], [[], []]);
});
