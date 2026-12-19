import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import { upgradeNativeToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { NATIVE_TAG_COPIED } from "../../../../src/adapters/collab/native/tag-fields.ts";
import { tagPlaceName } from "../../../../src/core/document/tags.ts";
import { projection, tagStack } from "../../../../src/core/text/runs.ts";
import { cells } from "../native/helpers.ts";
import { seed, written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openFormat4LiveSession>;
type Strategy = "derived" | "random";
type Details = Readonly<Record<string, string>>;

const APPLICATION = String.fromCharCode(0x1f);
const OLD = "Zoom in";
const WORDS = `<span class="tag-anchor" data-tag-cat="vfx" data-tag-name="${OLD}">zoom in fast</span>`;

function source(details: Details = {}): Uint8Array {
  return upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: `see ${WORDS} now` }, { id: "B", audioText: "two", visualText: `then ${WORDS} end` }],
    people: [{ id: "p1", name: "Ann" }],
    productionTags: [{ id: "t_zoom", cat: "vfx", name: OLD, notes: "keep", path: "fx/zoom.mov", ...details }]
  }));
}

function visual(session: Session, beat: string): Y.Text {
  const text = session.ydoc.getMap<Y.Text>("visuals").get(beat);
  assert.ok(text);
  return text;
}

function place(session: Session, beat: string) {
  let at = 0, from = -1, to = -1, key = "";
  for (const item of visual(session, beat).toDelta() as { insert: string; attributes?: Record<string, unknown> }[]) {
    const found = Object.keys(item.attributes ?? {}).find(name => name.startsWith("t:t:vfx:"));
    if (found) {
      if (from < 0) from = at;
      to = at + item.insert.length;
      key = found;
    }
    at += item.insert.length;
  }
  assert.ok(key, "tagged place in " + beat);
  return { key, from, to };
}

function at(beat: string, ordinal = 0) {
  return { cat: "vfx", name: OLD, rowId: beat, field: "visualText", ordinal } as const;
}

function give(session: Session, beat: string, change: Details, strategy: Strategy): string {
  if (strategy === "derived") {
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at(beat)], tags: [], fields: change }));
    const name = shown(session, beat).names.map(label => label.slice("t:vfx:".length)).find(label => label !== OLD);
    assert.ok(name);
    return name;
  }
  const { key, from, to } = place(session, beat), suffix = key.slice(key.indexOf(APPLICATION) + 1);
  assert.notEqual(suffix, key, "the stored mark carries an application suffix");
  const name = OLD + " ~" + String(session.ydoc.clientID);
  const before = session.document().productionTags.find(tag => tag?.name === OLD);
  assert.ok(before);
  const { cat, owner = "", notes = "", status = "needed", path = "" } = before;
  const made = written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat, owner, notes, status, path, name } }));
  assert.ok("created" in made);
  session.ydoc.getMap<Y.Map<unknown>>("tags").get(made.created)?.set(NATIVE_TAG_COPIED, true);
  written(session.commands.changeRegistry({ kind: "set", collection: "tags", ids: [made.created], fields: change }));
  session.ydoc.transact(() => {
    visual(session, beat).format(from, to - from, { [key]: null, ["t:t:vfx:" + name + APPLICATION + suffix]: true });
  });
  return name;
}

function shown(session: Session, beat: string) {
  const row = session.document().rows.find(entry => entry.id === beat);
  const runs = cells(String(row?.visualText)).filter(run => !run.atom && run.marks.tag);
  return { text: projection(runs), names: [...new Set(runs.map(run => tagStack(run.marks).join(" > ")))] };
}

function item(session: Session, name: string) {
  const found = session.document().productionTags.filter(tag => tag?.name === name);
  assert.equal(found.length, 1, "one item named " + name);
  return found[0];
}

function race(details: Details, run: (left: Session, right: Session, settle: () => void) => void): void {
  for (const [one, two] of [[4, 9], [9, 4]] as const) {
    const state = source(details);
    const open = (bytes: Uint8Array, client: number) => {
      const session = openFormat4LiveSession({ kind: "state", state: bytes }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
      session.ydoc.clientID = client;
      return session;
    };
    const left = open(state, one), right = open(state, two);
    try {
      run(left, right, () => {
        const a = left.encodeState(), b = right.encodeState();
        Y.applyUpdate(left.ydoc, b, "peer");
        Y.applyUpdate(right.ydoc, a, "peer");
        assert.deepEqual(right.document(), left.document(), "copies agree");
        const late = open(left.encodeState(), 77);
        try { assert.deepEqual(late.document(), left.document(), "a later join agrees"); } finally { late.close(); }
      });
    } finally { left.close(); right.close(); }
  }
}

test("control: random keys leave two labels on one place", () => {
  race({}, (left, right, settle) => {
    give(left, "A", { status: "have" }, "random");
    give(right, "A", { owner: "p1" }, "random");
    settle();
    assert.equal(shown(left, "A").names[0]?.split(" > ").length, 2);
  });
});

test("derived keys: two people changing different details of one repeat keep one label and both changes", () => {
  race({}, (left, right, settle) => {
    const name = give(left, "A", { status: "have" }, "derived");
    assert.equal(give(right, "A", { owner: "p1" }, "derived"), name);
    settle();
    assert.deepEqual(shown(left, "A"), { text: "zoom in fast", names: ["t:vfx:" + name] });
    const { status, owner, notes, path, unmergedEdits } = item(left, name) ?? {};
    assert.deepEqual({ status, owner, notes, path, unmergedEdits }, { status: "have", owner: "p1", notes: "keep", path: "fx/zoom.mov", unmergedEdits: undefined });
    assert.deepEqual(shown(left, "B").names, ["t:vfx:" + OLD]);
    assert.equal(item(left, OLD)?.status, "needed");
  });
});

test("derived keys: a change to a detail that already had a value beats the other person's copied value", () => {
  race({ status: "sourcing" }, (left, right, settle) => {
    const name = give(left, "A", { status: "have" }, "derived");
    give(right, "A", { owner: "p1" }, "derived");
    settle();
    const { status, owner, unmergedEdits } = item(left, name) ?? {};
    assert.deepEqual({ status, owner, unmergedEdits }, { status: "have", owner: "p1", unmergedEdits: undefined });
  });
});

test("derived keys: a detail set back to its default beats the other person's copied value", () => {
  race({ status: "have" }, (left, right, settle) => {
    const name = give(left, "A", { status: "needed" }, "derived");
    give(right, "A", { owner: "p1" }, "derived");
    settle();
    const { status, owner, unmergedEdits } = item(left, name) ?? {};
    assert.deepEqual({ status, owner, unmergedEdits }, { status: "needed", owner: "p1", unmergedEdits: undefined });
  });
});

test("derived keys: two people changing the same detail differently still see the other person's value", () => {
  race({ notes: "old" }, (left, right, settle) => {
    const name = give(left, "A", { notes: "left" }, "derived");
    give(right, "A", { notes: "right" }, "derived");
    settle();
    const { notes, unmergedEdits } = item(left, name) ?? {};
    assert.deepEqual([notes, ...(unmergedEdits ?? []).map(edit => edit.value)].sort(), ["left", "right"]);
  });
});

test("derived keys: two people changing different repeats stay separate", () => {
  race({}, (left, right, settle) => {
    const first = give(left, "A", { status: "have" }, "derived"), second = give(right, "B", { status: "sourcing" }, "derived");
    assert.notEqual(first, second);
    settle();
    assert.deepEqual([item(left, first)?.status, item(left, second)?.status], ["have", "sourcing"]);
    assert.deepEqual([shown(left, "A").names, shown(left, "B").names], [["t:vfx:" + first], ["t:vfx:" + second]]);
  });
});

for (const [where, offset] of [["inside", 4], ["at the end of", 12]] as const) {
  test(`derived keys: words typed ${where} the place while it gets its key stay in the one label`, () => {
    race({}, (left, right, settle) => {
      const name = give(left, "A", { status: "have" }, "derived"), { key, from } = place(right, "A");
      right.ydoc.transact(() => { visual(right, "A").insert(from + offset, "XY", { [key]: true }); });
      settle();
      const expected = "zoom in fast".slice(0, offset) + "XY" + "zoom in fast".slice(offset);
      assert.deepEqual(shown(left, "A"), { text: expected, names: ["t:vfx:" + name] });
    });
  });
}

function alone(run: (session: Session) => void): void {
  const session = openFormat4LiveSession({ kind: "state", state: source() }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
  try { run(session); } finally { session.close(); }
}

test("changing one repeat is one undo step that also takes back its item", () => {
  alone(session => {
    const before = session.document(), name = give(session, "A", { status: "have" }, "derived");
    const after = session.document();
    written(session.commands.undo());
    assert.deepEqual(session.document(), before);
    written(session.commands.redo());
    assert.deepEqual(session.document(), after);
    assert.equal(item(session, name)?.status, "have");
  });
});

test("the last repeat keeps the first item, so no item is left without a place", () => {
  alone(session => {
    give(session, "A", { status: "have" }, "derived");
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("B")], tags: [], fields: {}, cycle: true }));
    assert.deepEqual(shown(session, "B").names, ["t:vfx:" + OLD]);
    assert.deepEqual([item(session, OLD)?.status, session.document().productionTags.length], ["sourcing", 2]);
  });
});

test("two parts of one label that sit apart in a cell get different keys", () => {
  alone(session => {
    const { key, from, to } = place(session, "A");
    session.ydoc.transact(() => { visual(session, "A").insert(to, " gap ", {}); visual(session, "A").insert(to + 5, "again", { [key]: true }); });
    assert.equal(from > 0, true);
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("A")], tags: [], fields: { status: "have" } }));
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("A")], tags: [], fields: { status: "sourcing" } }));
    const [first = "", second = ""] = shown(session, "A").names.map(label => label.slice("t:vfx:".length));
    assert.notEqual(first, second);
    assert.deepEqual([item(session, first)?.status, item(session, second)?.status, item(session, OLD)?.status], ["have", "sourcing", "needed"]);
    assert.deepEqual(shown(session, "A").names, ["t:vfx:" + first, "t:vfx:" + second]);
  });
});

test("a place that is gone, or a category named by its item, is refused without a write", () => {
  alone(session => {
    const before = session.document();
    for (const places of [[at("A", 1)], [{ ...at("A"), cat: "prop" }], [at("A", -1)], [at("A"), at("A")], [at("A"), at("B", 1)]]) {
      assert.equal(session.commands.changeRegistry({ kind: "updatePlaces", places, tags: [], fields: { status: "have" } }).kind, "refused");
    }
    assert.equal(session.commands.changeRegistry({ kind: "untagPlace", place: at("A", 1) }).kind, "refused");
    assert.deepEqual(session.document(), before);
  });
});

function repeated(run: (session: Session) => void): void {
  alone(session => {
    const { key, to } = place(session, "A");
    session.ydoc.transact(() => { visual(session, "A").insert(to, " gap ", {}); visual(session, "A").insert(to + 5, "again", { [key]: true }); });
    run(session);
  });
}

test("several repeats and an item with no place change together in one undo step", () => {
  repeated(session => {
    written(session.commands.changeRegistry({ kind: "create", collection: "tags", fields: { cat: "vfx", name: "LUT grade" } }));
    const before = session.document();
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("A", 0), at("A", 1)], tags: [{ cat: "vfx", name: "LUT grade" }], fields: { status: "have" } }));
    const names = shown(session, "A").names.map(label => label.slice("t:vfx:".length));
    assert.equal(new Set(names).size, 2);
    assert.deepEqual([...names, "LUT grade", OLD].map(name => item(session, name)?.status), ["have", "have", "have", "needed"]);
    assert.equal(session.document().productionTags.length, 4);
    written(session.commands.undo());
    assert.deepEqual(session.document(), before);
  });
});

test("changing every repeat at once changes the one item, so nothing is split, in one undo step", () => {
  repeated(session => {
    const before = session.document();
    written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("A", 0), at("A", 1), at("B")], tags: [], fields: { status: "have" } }));
    assert.deepEqual([shown(session, "A").names, shown(session, "B").names], [["t:vfx:" + OLD], ["t:vfx:" + OLD]]);
    assert.deepEqual([item(session, OLD)?.status, session.document().productionTags.length], ["have", 1]);
    written(session.commands.undo());
    assert.deepEqual(session.document(), before);
  });
});

test("removing the label from one repeat leaves the other repeats and the words, in one undo step", () => {
  repeated(session => {
    const before = session.document();
    written(session.commands.changeRegistry({ kind: "untagPlace", place: at("A", 0) }));
    assert.deepEqual(shown(session, "A"), { text: "again", names: ["t:vfx:" + OLD] });
    assert.deepEqual(shown(session, "B").names, ["t:vfx:" + OLD]);
    assert.ok(visual(session, "A").toString().includes("zoom in fast gap again"));
    written(session.commands.undo());
    assert.deepEqual(session.document(), before);
  });
});

test("derived keys: deleting the words while they get a key leaves no label", () => {
  race({}, (left, right, settle) => {
    give(left, "A", { status: "have" }, "derived");
    const { from, to } = place(right, "A");
    right.ydoc.transact(() => { visual(right, "A").delete(from, to - from); });
    settle();
    assert.deepEqual(shown(left, "A"), { text: "", names: [] });
    assert.deepEqual(shown(left, "B").names, ["t:vfx:" + OLD]);
  });
});

test("marking every repeat done keeps the notes another person writes meanwhile, on the shared item or on one repeat", () => {
  const all = { kind: "updatePlaces", places: [at("A"), at("B")], tags: [], fields: { status: "have" } } as const;
  race({}, (left, right, settle) => {
    written(left.commands.changeRegistry({ kind: "updateTags", tags: [{ cat: "vfx", name: OLD }], fields: { notes: "new notes" } }));
    written(right.commands.changeRegistry(all));
    settle();
    assert.deepEqual([item(left, OLD)?.notes, item(left, OLD)?.status, left.document().productionTags.length], ["new notes", "have", 1]);
  });
  race({}, (left, right, settle) => {
    const name = give(left, "A", { notes: "new notes" }, "derived");
    written(right.commands.changeRegistry(all));
    settle();
    assert.deepEqual([item(left, name)?.notes, item(left, name)?.status], ["new notes", "needed"]);
    assert.deepEqual([item(left, OLD)?.notes, item(left, OLD)?.status], ["keep", "have"]);
  });
});

test("when two people split a repeat that already had a key of its own, one person's Undo leaves the other's item shown", () => {
  for (let turn = 0; turn < 8; turn++) {
    const old = tagPlaceName("vfx", OLD, "copy " + String(turn));
    const label = WORDS.replace(`"${OLD}"`, `"${old}"`);
    const state = upgradeNativeToFormat4(seedDocument(old, label));
    const open = (client: number) => {
      const session = openFormat4LiveSession({ kind: "state", state }, { actor: "Ann", sanitize: value => String(value), noticeJournal: true });
      session.ydoc.clientID = client;
      return session;
    };
    const left = open(turn % 2 ? 9 : 4), right = open(turn % 2 ? 4 : 9);
    try {
      const place = { ...at("A"), name: old };
      written(left.commands.changeRegistry({ kind: "updatePlaces", places: [place], tags: [], fields: { notes: "left" } }));
      written(right.commands.changeRegistry({ kind: "updatePlaces", places: [place], tags: [], fields: { status: "have" } }));
      const expected = shown(right, "A").names;
      Y.applyUpdate(left.ydoc, right.encodeState(), "peer");
      written(left.commands.undo());
      Y.applyUpdate(right.ydoc, left.encodeState(), "peer");
      assert.deepEqual([shown(left, "A").names, shown(right, "A").names], [expected, expected], old);
    } finally { left.close(); right.close(); }
  }
});

function seedDocument(name: string, label: string) {
  return seed({
    rows: [{ id: "A", audioText: "one", visualText: "see " + label + " now" }, { id: "B", audioText: "two", visualText: label }],
    productionTags: [{ id: "t_copy", cat: "vfx", name }]
  });
}

test("when two people gave one repeat its own item, one person's Undo leaves the other's label, and removing it brings no label back", () => {
  race({}, (left, right, settle) => {
    const name = give(left, "A", { notes: "left notes" }, "derived");
    assert.equal(give(right, "A", { status: "have" }, "derived"), name);
    settle();
    written(left.commands.undo());
    settle();
    assert.deepEqual(shown(left, "A"), { text: "zoom in fast", names: ["t:vfx:" + name] });
    assert.deepEqual([item(left, name)?.status, item(left, name)?.notes], ["have", "keep"]);
    written(left.commands.changeRegistry({ kind: "untagPlace", place: { ...at("A"), name } }));
    settle();
    assert.deepEqual(shown(right, "A"), { text: "", names: [] });
  });
});

test("two solo copies of one file name a repeat's own item alike, whichever repeat each copy changed first", () => {
  const text = `${WORDS} then ${WORDS}`;
  const open = () => openFormat4LiveSession({ kind: "state", state: upgradeNativeToFormat4(seed({
    rows: [{ id: "A", audioText: "one", visualText: text }, { id: "B", audioText: "two", visualText: WORDS }],
    productionTags: [{ id: "t_zoom", cat: "vfx", name: OLD }]
  })) }, { actor: "Ann", sanitize: value => String(value) }, () => {});
  const left = open(), right = open();
  try {
    const change = (session: Session, ordinal: number) =>
      written(session.commands.changeRegistry({ kind: "updatePlaces", places: [at("A", ordinal)], tags: [], fields: { status: "have" } }));
    change(left, 0);
    change(left, 0);
    change(right, 1);
    change(right, 0);
    const names = shown(left, "A").names;
    assert.equal(new Set(names).size, 2);
    assert.deepEqual(shown(right, "A").names, names);
  } finally { left.close(); right.close(); }
});
