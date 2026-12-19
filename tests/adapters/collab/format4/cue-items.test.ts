import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;

const cue = (text: string) => `<span class="audio-cue">${text}</span>`;
const marks = { cue: true } as const;
const item = (id: string, name: string, status: string) => ({ id, cat: "sound", name, status, owner: "p1", notes: "keep" });

function open(t: TestContext, cells: Record<string, string>, tags: readonly ReturnType<typeof item>[], client = 4, state?: Uint8Array): Session {
  const session = openFormat4LiveSession({ kind: "state", state: state ?? upgradeNativeToFormat4(seed({
    rows: Object.entries(cells).map(([id, audioText]) => ({ id, audioText, visualText: "" })),
    people: [{ id: "p1", name: "Ann" }], productionTags: [...tags]
  })) }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
  session.ydoc.clientID = client;
  t.after(() => session.close());
  return session;
}

function range(session: Session, beat: string, from: number, to = from) {
  const found = session.commands.anchorText({ beat, cell: "narration" }, from, to);
  assert.ok(found.kind === "anchored");
  return found.range;
}
const type = (session: Session, beat: string, at: number, text: string) => {
  for (const [index, letter] of [...text].entries()) written(session.commands.typeText(range(session, beat, at + index), letter, marks));
};
const sounds = (session: Session) => session.document().productionTags.flatMap(tag => tag?.cat === "sound" ? [tag.name + "/" + tag.status] : []);

test("letters typed into a cue rename its item, and Undo and Redo move the words and the name together", t => {
  const session = open(t, { A: cue("SFX: door slam") }, [item("t_door", "door slam", "have")]);
  type(session, "A", 14, "s");
  assert.deepEqual(sounds(session), ["door slams/have"]);
  const [kept] = session.document().productionTags;
  assert.deepEqual([kept?.id, kept?.owner, kept?.notes], ["t_door", "p1", "keep"]);
  written(session.commands.undo());
  assert.deepEqual(sounds(session), ["door slam/have"]);
  written(session.commands.redo());
  assert.deepEqual(sounds(session), ["door slams/have"]);
});

test("a cue edited while another beat still says the old words leaves that beat's item alone", t => {
  const session = open(t, { A: cue("SFX: door slam"), B: cue("SFX: door slam") }, [item("t_door", "door slam", "have")]);
  type(session, "A", 14, "s");
  assert.deepEqual(sounds(session), ["door slam/have", "door slams/needed"]);
});

test("typing through the name of another item renames neither it nor loses the cue's own", t => {
  const session = open(t, { A: cue("SFX: win") }, [item("t_win", "win", "have"), item("t_wind", "wind", "sourcing")]);
  type(session, "A", 8, "dow");
  assert.deepEqual(sounds(session), ["window/have", "wind/sourcing"]);
});

test("a new cue typed through an unused item's name leaves that item as it was", t => {
  const session = open(t, { A: cue("SFX: ") }, [item("t_wind", "wind", "have")]);
  type(session, "A", 5, "window");
  assert.deepEqual(sounds(session), ["wind/have", "window/needed"]);
});

test("a pause on another item's name makes the cue that item's, so a later edit carries it", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const session = open(t, { A: cue("SFX: ") }, [item("t_wind", "wind", "have")]);
  type(session, "A", 5, "wind");
  t.mock.timers.tick(5000);
  type(session, "A", 9, "s");
  assert.deepEqual(sounds(session), ["winds/have"]);
});

test("a cue's words replaced in one go keep its item, and clearing them leaves it out of the script", t => {
  const session = open(t, { A: cue("SFX: door slam") + "<br>" + cue("Music: theme") }, [item("t_door", "door slam", "have"), item("t_theme", "theme", "sourcing")]);
  written(session.commands.replaceText(range(session, "A", 5, 14), [{ text: "gate creak", marks }]));
  assert.deepEqual(sounds(session), ["gate creak/have", "theme/sourcing"]);
  written(session.commands.deleteText(range(session, "A", 0, 16)));
  assert.deepEqual(sounds(session), ["gate creak/have", "theme/sourcing"]);
});

test("Replace All over the same cue in two beats renames their one item", t => {
  const session = open(t, { A: cue("SFX: door slam"), B: cue("SFX: door slam") }, [item("t_door", "door slam", "have")]);
  const done = session.commands.replaceAll(["A", "B"].map(row => ({ row, cell: "narration" as const, start: 5, end: 9 })), "gate");
  assert.equal(done.kind, "written");
  assert.deepEqual(sounds(session), ["gate slam/have"]);
  written(session.commands.undo());
  assert.deepEqual(sounds(session), ["door slam/have"]);
});

const exchange = (first: Session, second: Session) => {
  Y.applyUpdate(second.ydoc, first.encodeState(), "peer");
  Y.applyUpdate(first.ydoc, second.encodeState(), "peer");
  assert.deepEqual(second.document(), first.document());
};

test("a co-writer's change to the item while a cue passes through another name is kept", t => {
  const first = open(t, { A: cue("SFX: win") }, [item("t_win", "win", "have"), item("t_wind", "wind", "sourcing")]);
  const peer = open(t, {}, [], 9, first.encodeState());
  type(first, "A", 8, "d");
  exchange(first, peer);
  written(peer.commands.changeRegistry({ kind: "set", collection: "tags", ids: ["t_win"], fields: { notes: "peer notes" } }));
  exchange(first, peer);
  type(first, "A", 9, "o");
  exchange(first, peer);
  assert.equal(peer.document().productionTags.find(tag => tag?.id === "t_win")?.notes, "peer notes");
  assert.deepEqual(sounds(peer), ["windo/have", "wind/sourcing"]);
});

test("a line a co-writer adds under the old words keeps the item while the first cue moves on", t => {
  const first = open(t, { A: cue("SFX: win"), B: cue("SFX: wi") }, [item("t_win", "win", "have"), item("t_wind", "wind", "sourcing")]);
  const peer = open(t, {}, [], 9, first.encodeState());
  type(first, "A", 8, "d");
  exchange(first, peer);
  type(peer, "B", 7, "n");
  exchange(first, peer);
  type(first, "A", 9, "o");
  assert.equal(first.document().productionTags.find(tag => tag?.id === "t_win")?.name, "win");
});

test("Undo between letters keeps a cue from taking the item whose name it passed", t => {
  const session = open(t, { A: cue("SFX: win") }, [item("t_win", "win", "have"), item("t_wind", "wind", "sourcing")]);
  type(session, "A", 8, "d");
  session.endTypingGroup();
  type(session, "A", 9, "o");
  written(session.commands.undo());
  type(session, "A", 9, "y");
  assert.deepEqual(sounds(session), ["windy/have", "wind/sourcing"]);
});

test("a cue typed through the name of another cue in its own beat keeps its item", t => {
  const session = open(t, { A: cue("SFX: win") + "<br>" + cue("Music: wind") }, [item("t_win", "win", "have"), item("t_wind", "wind", "sourcing")]);
  type(session, "A", 8, "do");
  assert.deepEqual(sounds(session), ["windo/have", "wind/sourcing"]);
});

test("typing past the 80 characters an item's name can hold does not lose the item on the next edit", t => {
  const long = "a".repeat(80);
  const session = open(t, { A: cue("SFX: " + long) }, [item("t_long", long, "have")]);
  type(session, "A", 85, "b");
  type(session, "A", 5, "x");
  assert.deepEqual(sounds(session), ["x" + "a".repeat(79) + "/have"]);
});

const edit = (parts: Partial<Parameters<Session["commands"]["writerEdit"]>[0]>) => ({ order: [], create: [], stamped: [], removeBeats: [], removeHeadings: [],
  removeComments: [], splices: [], marks: [], paragraphs: [], ...parts });
const stamp = { by: "Ann", at: "2026-12-19T10:00:00.000Z" };
const splice = (id: string, at: number, text: string) => ({ id, name: false, visual: false, from: at, to: at, insert: [{ runs: [{ text, marks }] }] });

test("one Writer edit of two cues holds the place of the one that passes through another item's name", t => {
  const session = open(t, { A: cue("SFX: win"), B: cue("SFX: rain") },
    [item("t_win", "win", "have"), item("t_rain", "rain", "have"), item("t_wind", "wind", "sourcing")]);
  assert.equal(session.commands.writerEdit(edit({ splices: [splice("A", 8, "d"), splice("B", 9, "s")] }), stamp).kind, "written");
  type(session, "A", 9, "o");
  assert.deepEqual(sounds(session), ["windo/have", "rains/have", "wind/sourcing"]);
});

test("one Writer edit that changes a cue and removes the other beat that said the same keeps the item", t => {
  const session = open(t, { A: cue("SFX: door slam"), B: cue("SFX: door slam") }, [item("t_door", "door slam", "have")]);
  assert.equal(session.commands.writerEdit(edit({ splices: [splice("A", 14, "s")], removeBeats: ["B"] }), stamp).kind, "written");
  assert.deepEqual(sounds(session), ["door slams/have"]);
});

test("a peer sees the renamed item and both copies agree", t => {
  const first = open(t, { A: cue("SFX: door slam"), B: "plain" }, [item("t_door", "door slam", "have")]);
  const peer = open(t, {}, [], 9, first.encodeState());
  type(first, "A", 14, "s");
  type(peer, "B", 5, "!");
  Y.applyUpdate(peer.ydoc, first.encodeState(), "peer");
  Y.applyUpdate(first.ydoc, peer.encodeState(), "peer");
  assert.deepEqual(sounds(peer), ["door slams/have"]);
  assert.deepEqual(peer.document(), first.document());
});
