import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { readHistoryCut, declareHistoryRoots } from "../../../../src/adapters/collab/native/history-reader.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { SCRIPT_ROWS } from "../../../../tools/random-history/ops.ts";
import { cells } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

after(() => { dom.window.close(); });

test("words typed into a newer beat while a restore lands are in no version and nobody is told", { timeout: 60_000 }, async t => {
  const kit = serverHarness(t, 55_000);
  const run = kit.launch();
  const port = await run.port();
  const source = migrateRows({ schema: 5, title: "T", docId: "d" + "1".repeat(32), rows: structuredClone(SCRIPT_ROWS) });
  const state = documentToFormat4(source, cells);
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const options = { actor: "w", sanitize: BODY_PORTS.sanitize, noticeJournal: true as const };
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
  t.after(() => bridge.close());
  let held: (() => void)[] | undefined;
  bridge.configure = link => { link.upload = (_, forward) => { if (held) held.push(forward); else forward(); }; };
  const clashes: unknown[] = [];
  let restored = 0;
  function writer(url: string, token: string) {
    const session = openFormat4LiveSession({ kind: "stored-script", state }, options);
    const relay = openFormat4Relay(session, {
      url, name: scriptId, token, sessionOptions: options,
      onEvent(event) {
        if (event.kind === "synced") { clashes.push(...relay.session().offlineNotice("returning")); relay.releaseOfflineGate(); }
        if (event.kind === "restored") restored++;
      }
    });
    t.after(relay.close);
    return { session, relay };
  }
  const ben = writer(`ws://127.0.0.1:${port}`, owner.token);
  const ann = writer(await bridge.listen(), guest.token);
  const http = sharedHistoryHttp(`http://127.0.0.1:${port}`, scriptId, owner.token);
  async function until(check: () => boolean | Promise<boolean>) {
    while (!await check()) await delay(20, undefined, { signal: t.signal });
  }
  const narration = (session: typeof ben.session) => session.document().rows.map(row => row.audioText);
  const type = (session: typeof ben.session, beat: string, text: string) => {
    const anchor = session.commands.anchorText({ beat, cell: "narration" }, 0, 0);
    assert.equal(anchor.kind, "anchored");
    assert.equal(session.commands.typeText(anchor.range, text, {}).kind, "written");
  };
  await until(() => ben.relay.status().firstSyncDone && ann.relay.status().firstSyncDone);
  // why: version 1 is the script before the newer beat exists
  type(ben.session, "A", "first ");
  await until(async () => (await http.list(t.signal)).cuts.length > 0);
  const version = Math.max(...(await http.list(t.signal)).cuts.map(cut => Number((cut as { sequence: number }).sequence)));
  const added = ben.session.commands.insertAdjacentBeat("C", "below");
  assert.equal(added.kind, "written");
  const newer = (added as { created: string }).created;
  await until(() => ann.session.document().rows.length === 4);
  await until(() => ben.relay.status().serverSaved && ann.relay.status().serverSaved);
  await delay(300);
  const proposal = prepareNativeHistoryRestore(await ben.relay.readHistoryBase(t.signal), new Uint8Array(await http.read(version, t.signal) as Uint8Array));

  held = [];
  type(ann.session, newer, "ANNSWORDS ");
  assert.equal(narration(ann.session)[3], "ANNSWORDS ");
  assert.equal(await http.restore(version, proposal, "Ben", t.signal), "restored");
  await until(() => restored === 2);
  const release = held;
  held = undefined;
  release.forEach(forward => forward());
  await until(() => Y.equalSnapshots(Y.snapshot(ann.session.ydoc), Y.snapshot(ben.session.ydoc)));
  await delay(600);

  console.log("Ann's screen:", JSON.stringify(narration(ann.session)));
  console.log("Ben's screen:", JSON.stringify(narration(ben.session)));
  console.log("Ann's Undo:", ann.session.commands.undo().kind, "notices:", clashes.length, "Ann's status:", JSON.stringify(ann.relay.status()));
  const listed = (await http.list(t.signal)).cuts as unknown as { sequence: number }[];
  const base = await ben.relay.readHistoryBase(t.signal);
  const full = new Y.Doc({ gc: false });
  Y.applyUpdate(full, base);
  const found: number[] = [];
  for (const cut of listed) {
    const old = new Y.Doc({ gc: false });
    declareHistoryRoots(full);
    Y.createDocFromSnapshot(full, Y.decodeSnapshotV2(new Uint8Array(await http.read(cut.sequence, t.signal) as Uint8Array)), old);
    if (JSON.stringify(readHistoryCut(old, reader => reader.document())).includes("ANNSWORDS")) found.push(cut.sequence);
    old.destroy();
  }
  full.destroy();
  console.log("versions listed:", listed.map(cut => cut.sequence).join(), "holding Ann's words:", found.join() || "none");
  assert.ok(!narration(ann.session).join().includes("ANNSWORDS"));
  assert.equal(found.length, 0);
});
