import "../../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { NativeSavedBeat } from "../../../../src/adapters/collab/native/pending-edits.ts";
import type { NativeRegistryChange } from "../../../../src/adapters/collab/native/registry-commands.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { open, receive, seed, written } from "../native/restore-harness.ts";
import type { RestoreTestSession } from "../native/restore-harness.ts";

const visual = toHtml([{ atom: "broll", id: "bs1", text: "B-roll:", marks: {} }, { text: " Harbour", marks: {} }]);
const audioText = toHtml([{ text: "The ", marks: {} }, { text: "lamp", marks: { tag: "t:prop:lamp" } }, { text: " glows", marks: {} }]);
const LAMP = { id: "t_lamp", cat: "prop", name: "lamp", owner: "p1", notes: "brass", status: "have" };
const ROPE = { id: "t_rope", cat: "prop", name: "rope", owner: "p2", notes: "ten metres", status: "sourcing" };
const SHOT = { id: "bs1", name: "Harbour", desc: "", status: "shot", reshoot: true, notes: "at dawn", owner: "p2", audioRef: "The lamp",
  location: "Pier", props: [{ id: "t_rope", name: "rope" }], origin: "script" };
const state = upgradeNativeToFormat4(seed({
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText, visualText: visual }, { id: "C", audioText: "charlie" }],
  people: [{ id: "p1", name: "Jordan" }, { id: "p2", name: "Sam" }], productionTags: [LAMP, ROPE], brollShots: [SHOT]
}));

function connect(...copies: RestoreTestSession[]) {
  for (const from of copies) for (const to of copies) if (from !== to) receive(to, from.encodeState());
}

function agree(...copies: RestoreTestSession[]) {
  connect(...copies);
  for (const copy of copies.slice(1)) assert.deepEqual(copy.document(), copies[0]?.document());
}

function change(session: RestoreTestSession, input: NativeRegistryChange) {
  return written(session.commands.changeRegistry(input));
}

const remove = (session: RestoreTestSession, collection: "people" | "tags" | "shots", ...ids: string[]) =>
  change(session, { kind: "remove", collection, ids });

function saved(session: RestoreTestSession): NativeSavedBeat {
  const entry = session.historyOutline().find(item => "beat" in item && item.beat.id === "B");
  assert.ok(entry && "beat" in entry);
  return structuredClone(entry.beat);
}

function removeAll(session: RestoreTestSession) {
  written(session.commands.removeRows(["B"]));
  remove(session, "shots", "bs1");
  remove(session, "tags", "t_lamp", "t_rope");
  remove(session, "people", "p1", "p2");
}

const tag = (session: RestoreTestSession, name: string) => session.document().productionTags.find(item => item?.name === name);
const records = (session: RestoreTestSession) => {
  const { people, productionTags, brollShots } = session.document();
  return { people, productionTags, brollShots };
};

function eachWay(name: string, run: (t: TestContext, person: RestoreTestSession, other: RestoreTestSession) => void) {
  for (const swapped of [false, true]) test(name + (swapped ? ", the other way round" : ""), t => {
    const first = open(state, 11), second = open(state, 22);
    t.after(first.close);
    t.after(second.close);
    if (swapped) run(t, second, first);
    else run(t, first, second);
  });
}

eachWay("a put-back brings back its deleted shot, items and owners in one undo step", (_t, person, other) => {
  const beat = saved(person), before = records(person);
  removeAll(other);
  agree(person, other);
  const gone = person.document();
  assert.deepEqual(records(person), { people: [], productionTags: [], brollShots: [] });
  written(person.commands.putBack(beat));
  agree(person, other);
  const back = person.document();
  assert.deepEqual(records(person), before);
  written(person.commands.undo());
  agree(person, other);
  assert.deepEqual(person.document(), gone);
  written(person.commands.redo());
  agree(person, other);
  assert.deepEqual(person.document(), back);
});

eachWay("records changed after the version come back as they were in it", (_t, person, other) => {
  const beat = saved(person), before = records(person);
  change(other, { kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "later", status: "unshot", owner: "" } });
  change(other, { kind: "removeProp", id: "bs1", prop: "t_rope" });
  change(other, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes: "later", path: "C:\\lamp.wav", owner: "" } });
  removeAll(other);
  agree(person, other);
  written(person.commands.putBack(beat));
  agree(person, other);
  assert.deepEqual(records(person), before);
});

eachWay("records that still exist keep today's values", (_t, person, other) => {
  const beat = saved(person);
  change(other, { kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "today" } });
  change(other, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes: "today" } });
  written(other.commands.removeRows(["B"]));
  agree(person, other);
  const today = records(person);
  written(person.commands.putBack(beat));
  agree(person, other);
  assert.deepEqual(records(person), today);
});

eachWay("a deleted owner comes back without taking over an item left unassigned", (_t, person, other) => {
  const beat = saved(person);
  change(other, { kind: "create", collection: "tags", fields: { cat: "prop", name: "anchor", owner: "p2" } });
  removeAll(other);
  agree(person, other);
  assert.equal(tag(person, "anchor")?.owner, "");
  written(person.commands.putBack(beat));
  agree(person, other);
  const { people, brollShots } = person.document();
  assert.deepEqual(people.map(({ name }) => name).sort(), ["Jordan", "Sam"]);
  assert.equal(people.find(({ id }) => id === brollShots[0]?.owner)?.name, "Sam");
  assert.equal(tag(person, "anchor")?.owner, "");
});

eachWay("new records with the same names are used instead of duplicates", (_t, person, other) => {
  const beat = saved(person);
  removeAll(other);
  const jordan = change(other, { kind: "create", collection: "people", fields: { name: "Jordan" } });
  const lamp = change(other, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Lamp", notes: "new" } });
  const shot = change(other, { kind: "create", collection: "shots", fields: { name: "Harbour", notes: "new" } });
  assert.ok("created" in jordan && "created" in lamp && "created" in shot);
  agree(person, other);
  const row = written(person.commands.putBack(beat)).created;
  agree(person, other);
  const { people, productionTags, brollShots } = person.document();
  assert.deepEqual(people.map(({ name }) => name), ["Jordan"]);
  assert.deepEqual(productionTags.map(item => [item?.id, item?.notes]), [[lamp.created, "new"]]);
  assert.deepEqual(brollShots.map(({ id, notes }) => [id, notes]), [[shot.created, "new"]]);
  assert.ok(person.readRow(row)?.visual.some(run => run.atom === "broll" && run.id === shot.created));
});

eachWay("a renamed item keeps its details for the beat that comes back", (_t, person, other) => {
  const beat = saved(person);
  written(other.commands.removeRows(["B"]));
  change(other, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { name: "lantern" } });
  agree(person, other);
  written(person.commands.putBack(beat));
  agree(person, other);
  assert.equal(tag(person, "lamp"), undefined);
  assert.equal(tag(person, "lantern")?.notes, "brass");
});

eachWay("a co-writer's edit made before the deletion reached them survives the put-back", (_t, person, other) => {
  const beat = saved(person);
  removeAll(person);
  change(other, { kind: "set", collection: "shots", ids: ["bs1"], fields: { notes: "at dusk" } });
  change(other, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { notes: "chrome" } });
  written(person.commands.putBack(beat));
  agree(person, other);
  assert.equal(person.document().brollShots[0]?.notes, "at dusk");
  assert.equal(tag(person, "lamp")?.notes, "chrome");
});

eachWay("an item made at the same moment keeps both people's details", (_t, person, other) => {
  const beat = saved(person);
  removeAll(person);
  agree(person, other);
  change(other, { kind: "create", collection: "tags", fields: { cat: "prop", name: "lamp", notes: "chrome" } });
  written(person.commands.putBack(beat));
  agree(person, other);
  const lamps = person.document().productionTags.filter(item => item?.name.toLowerCase() === "lamp");
  assert.equal(lamps.length, 1);
  const notes = [lamps[0]?.notes, ...(lamps[0]?.unmergedEdits ?? []).filter(edit => edit.field === "notes").map(edit => edit.value)];
  assert.deepEqual(notes.sort(), ["brass", "chrome"]);
});

eachWay("two people putting the beat back at once share one set of records", (_t, person, other) => {
  const beat = saved(person), before = records(person);
  removeAll(other);
  agree(person, other);
  written(person.commands.putBack(beat));
  written(other.commands.putBack(beat));
  agree(person, other);
  assert.deepEqual(records(person), before);
});

eachWay("one of two simultaneous put-backs can be undone and redone without emptying the other", (_t, person, other) => {
  const beat = saved(person), before = records(person);
  removeAll(other);
  agree(person, other);
  written(person.commands.putBack(beat));
  const kept = written(other.commands.putBack(beat)).created;
  agree(person, other);
  written(person.commands.undo());
  agree(person, other);
  assert.deepEqual(person.document().rows.map(({ id }) => id).sort(), ["A", "C", kept].sort());
  assert.deepEqual(records(person), before);
  written(person.commands.redo());
  agree(person, other);
  assert.deepEqual(records(person), before);
});

eachWay("a cue, a named person and a shot's place come back with the beat", (t, person, other) => {
  const cue = toHtml([{ text: "SFX: bell", marks: { cue: true } }, { text: "\nThen quiet", marks: {} }]);
  const who = toHtml([{ atom: "who", name: "Robin", text: "@Robin", marks: {} }, { text: "\n", marks: {} },
    { atom: "broll", id: "bs1", text: "B-roll:", marks: {} }, { text: " Harbour", marks: {} }]);
  const bytes = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: cue, visualText: who }], people: [{ id: "p3", name: "Robin" }],
    productionTags: [{ id: "t_bell", cat: "sound", name: "bell", owner: "", notes: "brass bell", status: "have" },
      { id: "t_pier", cat: "location", name: "Pier", owner: "p3", notes: "ask first", status: "have" }],
    brollShots: [{ ...SHOT, owner: "", props: [] }]
  }));
  const a = open(bytes, person.ydoc.clientID), b = open(bytes, other.ydoc.clientID);
  t.after(a.close);
  t.after(b.close);
  const beat = saved(a), before = records(a);
  written(b.commands.removeRows(["B"]));
  remove(b, "shots", "bs1");
  remove(b, "tags", "t_bell", "t_pier");
  remove(b, "people", "p3");
  agree(a, b);
  written(a.commands.putBack(beat));
  agree(a, b);
  assert.deepEqual(records(a), before);
});
