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
import { writerEditPlan } from "../../../../src/bootstrap/wiring/native-writer-edit.ts";
import { beatPos, caretAt, pasteText } from "../../../../src/core/flow/flow.ts";
import { createFlowLoadRuntime } from "../../../core/flow/load.ts";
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
      words: () => app.snapshot().offlineClashes.flatMap(card => card.words ? [[card.restore ? "restore" : "offline", card.words.record, card.words.text]] : []),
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
      type(beat: string, words: string, cell: "narration" | "visual" = "narration") {
        const anchor = session.commands.anchorText({ beat, cell }, 0, 0);
        assert.equal(anchor.kind, "anchored");
        assert.equal(session.commands.typeText(anchor.range, words, {}).kind, "written");
      },
      split(beat: string, at: number) {
        const anchor = session.commands.anchorText({ beat, cell: "narration" }, at, at);
        assert.equal(anchor.kind, "anchored");
        const split = session.commands.splitRow(anchor.range);
        assert.equal(split.kind, "written");
        return (split as { created: string }).created;
      },
      paste(beat: string, at: number, paragraphs: string[]) {
        let made = 0;
        const before = { rows: session.document().rows, comments: [] }, range = caretAt(beatPos(beat, at));
        const ports = { ...createFlowLoadRuntime().ports, operations: { id: "Paste", by: "Ann" }, newId: () => "Paste" + ++made };
        const result = pasteText(before, range, paragraphs.map(text => [{ text, marks: {} }]), ports);
        assert.ok(result && "rows" in result);
        const plan = writerEditPlan(before, result, range, ports);
        assert.ok(plan);
        assert.equal(session.commands.writerEdit(plan, { by: "Ann", at: "2026-12-24T00:00:00.000Z" }).kind, "written");
        return plan.create.map(row => row.id);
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
  // why: the higher client ID wins a field both set, so the offline writer's value is the one left out.
  // Lower IDs than 1024 are reserved, and the next update would replace one at random.
  ann.session.ydoc.clientID = 1024;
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
    half = ann.split(newer, 7);
    ann.type(half, "late ");
  });
  assert.deepEqual(ann.cards(), [["restore", "late ", false]]);
  assert.equal(ann.app.snapshot().offlineClashes[0]?.mine?.id, half);
  await finish();
  assert.equal(ann.text(newer), undefined);
  assert.equal(ann.text(half), "");
  assert.deepEqual([ben.cards(), viewer.cards()], [[], []]);
  const card = ann.app.snapshot().offlineClashes[0];
  assert.ok(card);
  assert.equal(ann.app.restoreOfflineClash(card, beat => ann.session.commands.putBack(beat).kind === "written"), true);
  assert.equal(ann.session.document().rows.filter(row => row.audioText === "late ").length, 1);
});

test("every paragraph pasted into a removed beat is offered", { timeout: 60_000 }, async t => {
  const { ben, ann, viewer, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  let pasted: string[] = [];
  await restore(() => { ann.hold(); pasted = ann.paste(newer, 7, ["one", "two", "three"]); });
  assert.equal(pasted.length, 2);
  const words = new Map(ann.app.snapshot().offlineClashes.map(card => [card.mine?.id, card.mine?.narration.map(run => run.text).join("")]));
  assert.deepEqual(words, new Map([[newer, "theirs one"], [pasted[0], "two"], [pasted[1], "three"]]));
  assert.equal(ann.cards().length, 3);
  await finish();
  assert.deepEqual([ben.cards(), viewer.cards()], [[], []]);
});

test("older words in a split half are not offered when only its visual was typed", { timeout: 60_000 }, async t => {
  const { ann, newBeat, restore, finish } = await room(t);
  const newer = await newBeat("B");
  let half = "";
  await restore(() => { ann.hold(); half = ann.split(newer, 3); ann.type(half, "wide ", "visual"); });
  await finish();
  assert.equal(ann.session.document().rows.find(row => row.id === half)?.visualText, "wide ");
  assert.deepEqual(ann.cards(), []);
});

const NOTE = { author: "w", createdAt: "2026-12-24T00:00:00.000Z" };

function done(result: { readonly kind: string }) {
  assert.equal(result.kind, "written", JSON.stringify(result));
}

async function records(place: Awaited<ReturnType<typeof room>>) {
  const { ben, ann, settled } = place, { commands } = ben.session;
  const at = commands.anchorText({ beat: "B", cell: "narration" }, 0, 0), quote = commands.anchorText({ beat: "A", cell: "narration" }, 0, 5);
  assert.ok(at.kind === "anchored" && quote.kind === "anchored");
  done(commands.createHeading(at.range, "H", "Scene"));
  done(commands.createComment({ ...NOTE, body: "body", field: "audioText", rowId: "A", anchorId: "c", quotedText: "first", range: quote.range }));
  done(commands.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop", notes: "note" } }));
  await settled();
  const item = ann.session.document().productionTags.find(tag => tag?.name === "Lamp")?.id, comment = ann.session.document().comments[0]?.id;
  assert.ok(item && comment);
  return (words: string) => {
    const name = ann.session.commands.anchorText({ beat: "H", cell: "name" }, 0, 5);
    assert.equal(name.kind, "anchored");
    done(ann.session.commands.renameHeading(name.range, words));
    done(ann.session.commands.setCommentBody({ comment }, words));
    done(ann.session.commands.changeRegistry({ kind: "set", collection: "tags", ids: [item], fields: { notes: words } }));
  };
}
const LATE = ["heading", "comment", "item"].map(record => ["restore", record, "late words"]);

test("late words in a heading, comment and item a restore removed are listed once, to the person who typed them", { timeout: 60_000 }, async t => {
  const place = await room(t), { ben, ann, viewer, restore, finish } = place, write = await records(place);
  await restore(() => { ann.hold(); write("late words"); });
  assert.deepEqual(ann.words(), LATE);
  await ann.reconnect();
  assert.deepEqual(ann.words(), LATE);
  await finish();
  assert.deepEqual([ann.words(), ben.words(), viewer.words()], [LATE, [], []]);
});

test("dismissed late words in removed records do not come back on reconnect", { timeout: 60_000 }, async t => {
  const place = await room(t), { ann, restore, finish } = place, write = await records(place);
  await restore(() => { ann.hold(); write("late words"); });
  ann.app.dismissOfflineClashes(true);
  await ann.reconnect();
  assert.deepEqual(ann.words(), []);
  await finish();
  assert.deepEqual(ann.words(), []);
});

test("words in removed records that the relay had saved before the restore raise no notice", { timeout: 60_000 }, async t => {
  const place = await room(t), { ann, settled, restore, finish } = place, write = await records(place);
  write("saved words");
  await settled();
  await restore();
  await finish();
  assert.deepEqual(ann.words(), []);
});
