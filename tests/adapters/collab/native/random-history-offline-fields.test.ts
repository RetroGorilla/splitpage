import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { declareHistoryRoots, readHistoryCut } from "../../../../src/adapters/collab/native/history-reader.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { AT, edit, picture, plain, random, SCRIPT_ROWS } from "../../../../tools/random-history/ops.ts";
import { cells } from "./helpers.ts";
import { BODY_PORTS } from "./record-harness.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

after(() => { dom.window.close(); });

const FROM = Number(process.env.RH_FROM ?? 0), COUNT = Number(process.env.RH_COUNT ?? 10);
const OUT = process.env.RH_OUT;
const RESTORE = process.env.RH_RESTORE === "1";

type Any = any;

const FIELDS = ["heading rename", "new heading", "comment body", "new comment", "new reply", "reply body", "item name", "item notes",
  "shot prop", "shot notes", "thumbnail name", "thumbnail note", "packaging title", "person name", "narration (control)"] as const;
type Field = typeof FIELDS[number];
const CHANGES = ["delete parent", "delete beat", "delete scene and its beats"] as const;

const must = (result: Any, what: string) => assert.equal(result.kind, "written", what + " " + JSON.stringify(result));
const range = (session: Any, beat: string, cell: string, from: number, to = from) => {
  const found = session.commands.anchorText({ beat, cell }, from, to);
  assert.equal(found.kind, "anchored", `anchor ${cell} ${beat} ${JSON.stringify(found)}`);
  return found.range;
};

function setup(session: Any): void {
  const c = session.commands;
  must(c.createHeading(range(session, "B", "narration", 0), "H1", "Second scene"), "heading");
  must(c.createComment({ id: "c1", author: "Ann", body: "first body", createdAt: AT, field: "audioText", rowId: "B",
    anchorId: "c1", quotedText: "char", range: range(session, "B", "narration", 0, 4) }), "comment");
  must(c.createReply(session.document().comments[0].id, { id: "r1", author: "Ann", body: "first reply", createdAt: AT }), "reply");
  must(c.changeRegistry({ kind: "create", collection: "people", fields: { name: "Crew" } }), "person");
  must(c.changeRegistry({ kind: "create", collection: "tags", fields: { name: "Lamp", cat: "prop" } }), "tag");
  must(c.typeText(range(session, "B", "visual", 0), "B-roll: desk", {}, { by: "Ben", at: AT }), "broll");
  c.closeBroll("B");
  must(c.changePackaging({ kind: "addTitle", text: "A title" }), "title");
  must(c.changePackaging({ kind: "addThumbnail", imageRef: picture(1), name: "A thumb" }), "thumbnail");
}

function write(session: Any, field: Field, mark: string): void {
  const c = session.commands, doc = session.document();
  const tag = doc.productionTags[0], shot = doc.brollShots[0];
  const thumb = doc.packaging?.thumbnails?.[0], title = doc.packaging?.titles?.[0];
  const comment = doc.comments[0]?.id, reply = doc.comments[0]?.replies[0]?.id;
  const set = (collection: string, id: string, fields: Any) => c.changeRegistry({ kind: "set", collection, ids: [id], fields });
  switch (field) {
    case "heading rename": {
      const name = doc.sections.find((head: Any) => head.id === "H1").name;
      return must(c.renameHeading(range(session, "H1", "name", 0, name.length), "Renamed " + mark), field);
    }
    case "new heading": return must(c.createHeading(range(session, "C", "narration", 0), "H2", "Scene " + mark), field);
    case "comment body": return must(c.setCommentBody({ comment }, "body " + mark), field);
    case "new comment": return must(c.createComment({ id: "c2", author: "Ann", body: "new " + mark, createdAt: AT, field: "audioText",
      rowId: "B", anchorId: "c2", quotedText: "lie", range: range(session, "B", "narration", 4, 7) }), field);
    case "new reply": return must(c.createReply(comment, { id: "r2", author: "Ann", body: "reply " + mark, createdAt: AT }), field);
    case "reply body": return must(c.setCommentBody({ comment, reply }, "reply " + mark), field);
    case "item name": return must(set("tags", tag.id, { name: "Lamp " + mark }), field);
    case "item notes": return must(set("tags", tag.id, { notes: "note " + mark }), field);
    case "shot prop": return must(c.changeRegistry({ kind: "addProp", id: shot.id, prop: "Prop " + mark }), field);
    case "shot notes": return must(set("shots", shot.id, { notes: "shot " + mark }), field);
    case "thumbnail name": return must(c.changePackaging({ kind: "renameThumbnail", id: thumb.id, name: "thumb " + mark }), field);
    case "thumbnail note": return must(c.changePackaging({ kind: "thumbnailNote", id: thumb.id, note: "tn " + mark }), field);
    case "packaging title": return must(c.changePackaging({ kind: "editTitle", id: title.id, text: "Edited " + mark }), field);
    case "person name": return must(set("people", doc.people[0].id, { name: "Crew " + mark }), field);
    case "narration (control)": return must(c.typeText(range(session, "B", "narration", 0), mark, {}, { by: "Ann", at: AT }), field);
  }
}

function deleteParent(session: Any, field: Field): string {
  const c = session.commands, doc = session.document();
  const remove = (collection: string, id: string) => c.changeRegistry({ kind: "remove", collection, ids: [id] });
  if (field.startsWith("heading") || field === "new heading") { must(c.removeHeading("H1"), "remove heading"); return "removed the H1 heading"; }
  if (field.includes("comment") || field.includes("reply")) { must(c.removeComment({ comment: doc.comments[0].id }), "remove comment"); return "removed the comment thread"; }
  if (field === "person name") { must(remove("people", doc.people[0].id), "remove person"); return "removed the person"; }
  if (field.startsWith("item")) { must(remove("tags", doc.productionTags[0].id), "remove item"); return "removed the item"; }
  if (field.startsWith("shot ")) { must(remove("shots", doc.brollShots[0].id), "remove shot"); return "removed the B-roll shot"; }
  if (field.startsWith("thumbnail")) { must(c.changePackaging({ kind: "removeThumbnail", id: doc.packaging.thumbnails[0].id }), "remove thumb"); return "removed the thumbnail"; }
  if (field === "packaging title") { must(c.changePackaging({ kind: "removeTitle", id: doc.packaging.titles[0].id }), "remove title"); return "removed the title"; }
  must(c.removeRows(["B"]), "remove beat");
  return "removed the beat";
}

function change(session: Any, what: typeof CHANGES[number], field: Field): string {
  const c = session.commands;
  if (what === "delete parent") return deleteParent(session, field);
  if (what === "delete beat") { must(c.removeRows(["B"]), "remove beat"); return "removed beat B"; }
  must(c.removeRows(["B", "C"]), "remove beats");
  if (session.document().sections.some((head: Any) => head.id === "H1")) must(c.removeHeading("H1"), "remove heading");
  return "removed the scene (H1, beats B and C)";
}

const options = (actor: string) => ({ actor, sanitize: BODY_PORTS.sanitize, noticeJournal: true as const });

function report(line: Record<string, unknown>) {
  if (OUT) appendFileSync(OUT, JSON.stringify(line) + "\n");
  else console.log(JSON.stringify(line));
}

test(`offline words outside beat cells, seeds ${FROM}-${FROM + COUNT - 1}${RESTORE ? " with a restore" : ""}`, { timeout: 3_600_000 }, async t => {
  const kit = serverHarness(t, 3_600_000);
  const run = kit.launch();
  const port = await run.port();
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const rand = random(seed + 1);
    const field = FIELDS[seed % FIELDS.length] as Field;
    const what = RESTORE ? "restore" : CHANGES[Math.floor(seed / FIELDS.length) % CHANGES.length] as typeof CHANGES[number];
    const source = migrateRows({ schema: 5, title: "Random", docId: "d" + seed.toString(16).padStart(32, "0"),
      rows: structuredClone(SCRIPT_ROWS), sections: [{ id: "H0", name: "Opening", firstSceneId: "A" }] });
    const state = documentToFormat4(source, cells);
    const closing: (() => unknown)[] = [];
    try {
      const { scriptId, owner } = await run.createScriptWithCredentials(randomUUID(), state);
      assert.ok(owner);
      const http = sharedHistoryHttp(`http://127.0.0.1:${port}`, scriptId, owner.token);
      const until = async (check: () => boolean | Promise<boolean>, name: string) => {
        const deadline = Date.now() + 8000;
        while (!await check()) {
          if (Date.now() > deadline) throw new Error("timed out: " + name);
          await delay(10, undefined, { signal: t.signal });
        }
      };
      const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
      const url = await bridge.listen();
      closing.push(() => bridge.close());
      let offline = false;
      bridge.configure = link => { if (offline) queueMicrotask(() => link.cut()); };
      function writer(name: string, target: string) {
        const session = openFormat4LiveSession({ kind: "stored-script", state }, options(name));
        const told: unknown[] = [], events: string[] = [];
        let synced = 0;
        const relay = openFormat4Relay(session, {
          url: target, name: scriptId, token: owner!.token, sessionOptions: options(name),
          onEvent(event) {
            if (event.kind !== "status") events.push(event.kind);
            if (event.kind === "synced") {
              told.push(...relay.session().offlineNotice("returning"));
              relay.releaseOfflineGate();
              synced++;
            }
          }
        });
        closing.push(() => relay.close());
        return { session, relay, told, events, synced: () => synced };
      }
      const ben = writer("Ben", `ws://127.0.0.1:${port}`);
      const ann = writer("Ann", url);
      const same = () => Y.equalSnapshots(Y.snapshot(ben.session.ydoc), Y.snapshot(ann.session.ydoc));
      const quiet = (one: typeof ben) => one.relay.status().connected && one.relay.status().pendingChangeCount === 0;
      const settled = () => until(() => quiet(ben) && quiet(ann) && same(), "agree");
      await until(() => ben.relay.status().firstSyncDone && ann.relay.status().firstSyncDone, "first sync");
      must(ben.session.commands.typeText(range(ben.session, "A", "narration", 0), "v ", {}, { by: "Ben", at: AT }), "first");
      await settled();
      await until(async () => (await http.list(t.signal)).cuts.length > 0, "a version");
      const cutsNow = async () => (await http.list(t.signal)).cuts as unknown as { sequence: number }[];
      const before = Math.max(...(await cutsNow()).map(cut => cut.sequence));
      setup(ben.session);
      await settled();

      offline = true;
      for (const link of bridge.links) if (!link.closed) link.cut();
      await until(() => !ann.relay.status().connected, "offline");
      const mark = String.fromCharCode(0x4e00 + seed) + "q";
      write(ann.session, field, mark);
      assert.ok(JSON.stringify(ann.session.document()).includes(mark), "offline write does not show");

      const noise: string[] = [];
      const ctx = { next: 9000, typed: [] as string[] };
      for (let i = process.env.RH_QUIET === "1" ? 0 : Math.floor(rand() * 4); i > 0; i--) {
        const kind = ["type", "typeVisual", "status", "length", "person", "title"][Math.floor(rand() * 6)] as string;
        const done = edit(ben.session, kind, rand, ctx);
        if (done) noise.push(done);
      }
      let did: string;
      if (what === "restore") {
        await until(() => quiet(ben), "saved");
        await delay(150);
        const proposal = prepareNativeHistoryRestore(await ben.relay.readHistoryBase(t.signal),
          new Uint8Array(await http.read(before, t.signal) as Uint8Array));
        assert.equal(await http.restore(before, proposal, "Ben", t.signal), "restored");
        did = "restored the version before the parents existed";
      } else did = change(ben.session, what, field);
      await until(() => quiet(ben), "Ben sent");
      assert.ok(!JSON.stringify(ben.session.document()).includes(mark), "the offline write reached the relay early");

      offline = false;
      const count = ann.synced();
      ann.relay.reconnectWithToken(owner.token);
      await until(() => ann.synced() > count, "Ann synced");
      await settled();
      await delay(60);

      const shows = (session: Any) => {
        const doc = session.document();
        return JSON.stringify(doc).includes(mark) || doc.rows.some((row: Any) => (plain(row.audioText) + plain(row.visualText)).includes(mark));
      };
      const inScript = shows(ann.session), inNotice = JSON.stringify(ann.told).includes(mark);
      const found: number[] = [];
      if (!inScript) {
        const full = new Y.Doc({ gc: false });
        Y.applyUpdate(full, await ben.relay.readHistoryBase(t.signal));
        declareHistoryRoots(full);
        for (const cut of await cutsNow()) {
          const old = new Y.Doc({ gc: false });
          Y.createDocFromSnapshot(full, Y.decodeSnapshotV2(new Uint8Array(await http.read(cut.sequence, t.signal) as Uint8Array)), old);
          if (JSON.stringify(readHistoryCut(old, reader => reader.document())).includes(mark)) found.push(cut.sequence);
          old.destroy();
        }
        full.destroy();
      }
      const hidden = !inScript && Buffer.from(await ben.relay.readHistoryBase(t.signal)).includes(Buffer.from(mark));
      let undoBrings: boolean | null = null;
      if (!inScript && what !== "restore") {
        for (let i = 0; i < 2 && !shows(ben.session); i++) ben.session.commands.undo();
        undoBrings = shows(ben.session);
      }
      report({ seed, ok: true, field, what, did, noise, inScript, inNotice, versions: found, undoBrings, hidden,
        events: [...new Set(ann.events)] });
    } catch (error) {
      report({ seed, ok: false, field, what, error: String((error as Error).message).slice(0, 600) });
    } finally {
      for (const close of closing.reverse()) {
        try { await close(); } catch { /* why: cleanup after a fault */ }
      }
    }
  }
});
