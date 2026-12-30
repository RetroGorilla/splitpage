import "../../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type * as Y from "yjs";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { NativeSavedBeat } from "../../../../src/adapters/collab/native/pending-edits.ts";
import type { NativeRegistryChange } from "../../../../src/adapters/collab/native/registry-commands.ts";
import { mintTagId } from "../../../../src/core/document/tags.ts";
import { toHtml } from "../../../../src/core/text/html.ts";
import { withTagStack } from "../../../../src/core/text/runs.ts";
import { anchor, open, receive, seed, written } from "../native/restore-harness.ts";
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

const shot = (session: RestoreTestSession, id: string) => session.document().brollShots.find(item => item.id === id);
const beatRuns = (session: RestoreTestSession, id: string) => {
  const row = session.readRow(id);
  assert.ok(row);
  return row;
};
const keys = (session: RestoreTestSession, id: string) => beatRuns(session, id).visual.flatMap(run => run.atom === "broll" ? [run.id] : []);
function words(session: RestoreTestSession, id = session.document().rows.find(row => !["A", "C"].includes(row.id))?.id ?? "") {
  return beatRuns(session, id).narration.map(run => [run.text, run.marks.tag]);
}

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
  assert.deepEqual(words(person), [["The ", undefined], ["lantern", "t:prop:lantern"], [" glows", undefined]]);
});

eachWay("the words of a merged item read as the item it is now", (_t, person, other) => {
  const beat = saved(person);
  written(other.commands.removeRows(["B"]));
  const lantern = change(other, { kind: "create", collection: "tags", fields: { cat: "prop", name: "lantern", notes: "steel" } });
  assert.ok("created" in lantern);
  change(other, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { name: "lantern" } });
  agree(person, other);
  assert.equal(person.document().productionTags.filter(item => item?.name === "lantern").length, 1);
  written(person.commands.putBack(beat));
  agree(person, other);
  assert.equal(tag(person, "lamp"), undefined);
  assert.deepEqual(words(person), [["The ", undefined], ["lantern", "t:prop:lantern"], [" glows", undefined]]);
});

for (const both of [false, true]) {
  eachWay(both ? "an item named inside another follows both new names"
    : "words a new name can't be put into stay as saved, with their own item", (t, person, other) => {
    const bytes = upgradeNativeToFormat4(seed({
      rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: toHtml([{ text: "red ", marks: { tag: "t:prop:red lamp" } },
        { text: "lamp", marks: withTagStack({}, ["t:prop:red lamp", "t:prop:lamp"]) }]) }],
      productionTags: [LAMP, { ...ROPE, id: "t_red", name: "red lamp" }].map(item => ({ ...item, owner: "" }))
    }));
    const a = open(bytes, person.ydoc.clientID), b = open(bytes, other.ydoc.clientID);
    t.after(a.close);
    t.after(b.close);
    const beat = saved(a), before = words(a, "B");
    written(b.commands.removeRows(["B"]));
    change(b, { kind: "set", collection: "tags", ids: ["t_lamp"], fields: { name: "lantern" } });
    if (both) change(b, { kind: "set", collection: "tags", ids: ["t_red"], fields: { name: "red lantern" } });
    agree(a, b);
    written(a.commands.putBack(beat));
    agree(a, b);
    const names = a.document().productionTags.map(item => [item?.name, item?.notes]).sort();
    if (both) {
      assert.equal(words(a).map(([text]) => text).join(""), "red lantern");
      assert.deepEqual(names, [["lantern", "brass"], ["red lantern", "ten metres"]]);
    } else {
      assert.deepEqual(words(a), before);
      assert.deepEqual(names, [["lamp", "brass"], ["lantern", "brass"], ["red lamp", "ten metres"]]);
    }
    written(a.commands.undo());
    agree(a, b);
    assert.equal(tag(a, "lamp"), undefined);
  });
}

const typedLine = (session: RestoreTestSession, beat: string, close: boolean) => {
  written(session.commands.typeText(anchor(session, 0, 0, beat, "visual"), "B-roll: Harbour", {}));
  if (close) written(session.commands.closeBroll(beat));
};

for (const close of [true, false]) {
  eachWay("a shot with its own " + (close ? "" : "just typed ") + "line is not taken by the beat put back", (_t, person, other) => {
    const beat = saved(person), before = shot(person, "bs1");
    written(other.commands.removeRows(["B"]));
    remove(other, "shots", "bs1");
    if (!close) change(other, { kind: "create", collection: "shots", fields: { name: "Harbour", notes: "new" } });
    typedLine(other, "C", close);
    agree(person, other);
    const typed = other.document().brollShots.map(({ id }) => id);
    assert.equal(typed.length, 1);
    const back = written(person.commands.putBack(beat)).created;
    agree(person, other);
    assert.deepEqual(keys(person, back), ["bs1"]);
    assert.deepEqual(shot(person, "bs1"), before);
    assert.equal(person.document().brollShots.length, 2);
    if (close) assert.deepEqual(keys(person, "C"), typed);
  });
}

eachWay("a shot whose line is in an archived beat is not taken by the beat put back", (_t, person, other) => {
  const beat = saved(person);
  written(other.commands.removeRows(["B"]));
  remove(other, "shots", "bs1");
  typedLine(other, "C", true);
  written(other.commands.setField({ kind: "editor-beat", id: "C", field: "beatArchived" }, true));
  agree(person, other);
  assert.equal(person.document().rows.some(({ id }) => id === "C"), false);
  const back = written(person.commands.putBack(beat)).created;
  agree(person, other);
  assert.deepEqual(keys(person, back), ["bs1"]);
});

eachWay("a shot whose line moved to another beat keeps it, and the beat put back gets its own", (_t, person, other) => {
  const beat = saved(person);
  written(other.commands.joinRow("B", "A", " "));
  agree(person, other);
  const back = written(person.commands.putBack(beat)).created;
  agree(person, other);
  const [fresh] = keys(person, back);
  assert.ok(fresh && fresh !== "bs1");
  assert.deepEqual(keys(person, "A"), ["bs1"]);
  assert.equal(shot(person, fresh)?.notes, "at dawn");
});

eachWay("two saved lines of one name never share one new shot", (t, person, other) => {
  const line = (id: string) => [{ atom: "broll" as const, id, text: "B-roll:", marks: {} }, { text: " Harbour", marks: {} }];
  const bytes = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "bravo", visualText: toHtml([...line("bs1"), { text: "\n", marks: {} }, ...line("bs2")]) }],
    brollShots: [{ ...SHOT, owner: "", props: [] }, { ...SHOT, id: "bs2", notes: "at dusk", owner: "", props: [] }]
  }));
  const a = open(bytes, person.ydoc.clientID), b = open(bytes, other.ydoc.clientID);
  t.after(a.close);
  t.after(b.close);
  const beat = saved(a);
  written(b.commands.removeRows(["B"]));
  remove(b, "shots", "bs1", "bs2");
  const made = change(b, { kind: "create", collection: "shots", fields: { name: "Harbour", notes: "new" } });
  assert.ok("created" in made);
  agree(a, b);
  const back = written(a.commands.putBack(beat)).created;
  agree(a, b);
  assert.deepEqual(keys(a, back), [made.created, "bs2"]);
  assert.equal(shot(a, "bs2")?.notes, "at dusk");
  assert.equal(a.document().brollShots.length, 2);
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

for (const own of [true, false]) for (const how of ["merged", "text only when saved"] as const) for (const together of [true, false]) {
  eachWay(`a shot put back keeps its prop's name when the old name is tagged again, for a prop ${how}, ${own ? "with an id of its own" : "with the id its name gives"}, renamed ${together ? "at the same moment" : "later"}`, (t, person, other) => {
    const rope = { ...ROPE, id: own ? "t_rope" : mintTagId("prop", "rope"), owner: "", notes: "", status: "needed" };
    const cable = { ...rope, id: own ? "t_cable" : mintTagId("prop", "cable"), name: "cable" }, item = how === "merged" ? cable : rope;
    const bytes = upgradeNativeToFormat4(seed({
      rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "bravo", visualText: visual },
        { id: "C", audioText: toHtml([{ text: item.name, marks: { tag: "t:prop:" + item.name } }]) }],
      productionTags: how === "merged" ? [rope, cable] : [rope],
      brollShots: [{ ...SHOT, owner: "", props: [{ id: rope.id, name: "rope" }] }]
    }));
    const a = open(bytes, person.ydoc.clientID), b = open(bytes, other.ydoc.clientID);
    t.after(a.close);
    t.after(b.close);
    const props = (session: RestoreTestSession) => (shot(session, "bs1")?.props ?? []).map(prop => prop?.name);
    const stored = (session: RestoreTestSession) => {
      const map = session.ydoc.getMap<Y.Map<Y.Map<Y.Map<unknown>>>>("shots").get("bs1")?.get("props");
      assert.ok(map);
      return [...map].flatMap(([key, entry]) => entry.get("removed") ? [] : [key]);
    };
    const unrecorded = (session: RestoreTestSession) => stored(session).filter(key => {
      const record = session.ydoc.getMap<Y.Map<unknown>>("tags").get(key);
      return !key.startsWith("n:") && (!record || record.get("removed") === true);
    });
    if (how !== "merged") remove(b, "tags", rope.id);
    agree(a, b);
    const beat = saved(a);
    if (how === "merged") {
      change(b, { kind: "set", collection: "tags", ids: [rope.id], fields: { name: "cable" } });
      remove(b, "tags", String(tag(b, "cable")?.id));
    }
    written(b.commands.removeRows(["B"]));
    remove(b, "shots", "bs1");
    agree(a, b);
    // why: words shown with another id than the deleted item's are not where it went, so the merged prop returns as itself
    const shown = String(tag(b, item.name)?.id), back = how === "merged" && own ? "rope" : item.name;
    written(a.commands.putBack(beat));
    if (!together) {
      agree(a, b);
      assert.deepEqual([props(a), unrecorded(a)], [[back], []]);
    }
    change(b, { kind: "set", collection: "tags", ids: [shown], fields: { name: "hose" } });
    agree(a, b);
    const kept = props(a);
    assert.deepEqual([kept, unrecorded(a)], [[together || back !== item.name ? back : "hose"], []]);
    written(b.commands.replaceText(anchor(b, 0, 0, "A"), [{ text: item.name, marks: { tag: "t:prop:" + item.name } }]));
    agree(a, b);
    assert.deepEqual([props(a), props(b)], [kept, kept]);
    written(a.commands.undo());
    agree(a, b);
    assert.equal(shot(a, "bs1"), undefined);
    written(a.commands.redo());
    agree(a, b);
    assert.deepEqual(unrecorded(a), []);
  });
}

eachWay("a line kept on a conflict card keeps its shot, and the beat put back gets its own", (t, person, other) => {
  const at = "2026-12-01T10:00:00.000Z";
  const bytes = upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "bravo", visualText: visual }], brollShots: [{ ...SHOT, owner: "", props: [] }],
    comments: [{ id: "card", rowId: "A", field: "visualText", anchorId: null, quotedText: "", author: "Ann", body: visual, resolved: false,
      createdAt: at, updatedAt: at, kind: "conflict", conflictField: "Visual", emptyValue: false, replies: [] }]
  }));
  const a = open(bytes, person.ydoc.clientID), b = open(bytes, other.ydoc.clientID);
  t.after(a.close);
  t.after(b.close);
  assert.match(String(a.document().comments[0]?.body), /data-broll-id="bs1"/);
  const beat = saved(a);
  written(b.commands.removeRows(["B"]));
  agree(a, b);
  const back = written(a.commands.putBack(beat)).created;
  agree(a, b);
  const [fresh] = keys(a, back);
  assert.ok(fresh && fresh !== "bs1");
  assert.equal(shot(a, fresh)?.notes, "at dawn");
});
