import { test } from "node:test";
import assert from "node:assert/strict";
import { archivedBeats, projectArchive } from "../../../src/core/document/archive.ts";
import { mergeStates } from "../../../src/core/merge-states.ts";
import type { MergeDoc } from "../../../src/core/merge/states.ts";
import { fakeMigration, migratedThenSet } from "../migrate-ports.ts";
import { EDITOR, FIXED_ISO, fakeDecoder } from "./fakes.ts";

interface Scene { id: string; name: string; firstSceneId: string }
interface Tag { id: string; cat: string; name: string; notes?: string; unmergedEdits?: { field: string; value: string }[] }
interface Script { beats: string[]; scenes: Scene[]; tags: Tag[]; hidden?: string[]; reworded?: Record<string, string> }
type Side = Script | MergeDoc;
type Change = (script: Script) => void;

const copy = <T>(value: T): T => structuredClone(value);
const isScript = (side: Side): side is Script => "beats" in side;

function documentOf(side: Side) {
  if (!isScript(side)) return migratedThenSet(copy(side));
  const row = (id: string) => ({ id, audioText: side.reworded?.[id] ?? "Words " + id, visualText: "" });
  const doc = { title: "T", docId: "names", rows: side.beats.map(row), sections: copy(side.scenes), productionTags: side.tags, comments: [], people: [], brollShots: [] };
  projectArchive(doc, new Set(side.hidden));
  return migratedThenSet(doc);
}

function merge(base: Side | null, mine: Side, theirs: Side): MergeDoc {
  const migration = fakeMigration();
  return mergeStates(base && documentOf(base), documentOf(mine), documentOf(theirs), { migrate: migration.ports, ids: migration.ids,
    decode: fakeDecoder([]).decode, clock: { nowIso: () => FIXED_ISO }, editor: () => EDITOR }).merged as unknown as MergeDoc;
}

const scenes = (doc: MergeDoc) => (doc.sections ?? []) as Scene[];
const tags = (doc: MergeDoc) => (doc.productionTags ?? []) as unknown as Tag[];
const layout = (doc: MergeDoc) => scenes(doc).map(scene => scene.name + "@" + scene.firstSceneId);
const cards = (doc: MergeDoc) => (doc.comments ?? []).map(card => String(card["conflictField"]) + " = " + String(card["titleValue"]));
const names = (doc: MergeDoc) => [...scenes(doc).map(scene => scene.name), ...(doc.comments ?? []).map(card => card["titleValue"])];
const result = (doc: MergeDoc) => ({ rows: doc.rows.map(row => row.id), scenes: scenes(doc), tags: tags(doc), cards: doc.comments });

const BASE: Script = { beats: ["a", "b", "c", "d"], scenes: [{ id: "s1", name: "Kitchen", firstSceneId: "a" }, { id: "s2", name: "Attic", firstSceneId: "c" }],
  tags: [{ id: "t_kettle", cat: "prop", name: "Kettle" }] };
const changed = (...changes: Change[]): Script => { const script = copy(BASE); changes.forEach(change => { change(script); }); return script; };
const rename = (id: string, name: string): Change => script => { script.scenes = script.scenes.map(scene => scene.id === id ? { ...scene, name } : scene); };
const add = (id: string, name: string, firstSceneId: string): Change => script => { script.scenes.push({ id, name, firstSceneId }); };
const unhead = (id: string): Change => script => { script.scenes = script.scenes.filter(scene => scene.id !== id); };
const cut = (...ids: string[]): Change => script => {
  for (const id of ids) {
    const next = script.beats[script.beats.indexOf(id) + 1], taken = script.scenes.some(scene => scene.firstSceneId === next);
    script.scenes = script.scenes.flatMap(scene => scene.firstSceneId !== id ? [scene] : next && !taken ? [{ ...scene, firstSceneId: next }] : []);
    script.beats = script.beats.filter(beat => beat !== id);
  }
};
const order = (...ids: string[]): Change => script => { script.beats = ids; };
const retag = (name: string, notes = ""): Change => script => { script.tags = [{ id: "t_kettle", cat: "prop", name, notes }]; };

function settles(base: Side | null, mine: Side, theirs: Side, label: string): MergeDoc {
  const first = merge(base, mine, theirs);
  assert.deepEqual(result(merge(base, mine, theirs)), result(first), label + ": the same merge again");
  for (const copyOf of [mine, theirs]) {
    assert.deepEqual(result(merge(base, first, copyOf)), result(first), label + ": the result is mine");
    assert.deepEqual(result(merge(base, copyOf, first)), result(first), label + ": the result is the file");
    assert.deepEqual(result(merge(copyOf, first, copyOf)), result(first), label + ": from that copy on");
  }
  return first;
}

interface Case { readonly name: string; readonly mine: Change[]; readonly theirs: Change[]; readonly layout: string[]; readonly cards: string[];
  readonly swapped?: { readonly layout: string[]; readonly cards: string[] } }

const CASES: readonly Case[] = [
  { name: "a heading renamed in both copies", mine: [rename("s2", "Garden")], theirs: [rename("s2", "Porch")],
    layout: ["Kitchen@a", "Porch@c"], cards: ["Porch · Scene name = Garden"],
    swapped: { layout: ["Kitchen@a", "Garden@c"], cards: ["Garden · Scene name = Porch"] } },
  { name: "the first heading renamed in both copies", mine: [rename("s1", "Garden")], theirs: [rename("s1", "Porch")],
    layout: ["Porch@a", "Attic@c"], cards: ["Porch · Scene name = Garden"],
    swapped: { layout: ["Garden@a", "Attic@c"], cards: ["Garden · Scene name = Porch"] } },
  { name: "the same new name in both copies", mine: [rename("s2", "Garden")], theirs: [rename("s2", "Garden")], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "names that differ only in spaces around them", mine: [rename("s2", "Garden ")], theirs: [rename("s2", " Garden")], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "names that differ in case", mine: [rename("s2", "garden")], theirs: [rename("s2", "Garden")],
    layout: ["Kitchen@a", "Garden@c"], cards: ["Garden · Scene name = garden"], swapped: { layout: ["Kitchen@a", "garden@c"], cards: ["garden · Scene name = Garden"] } },
  { name: "a name only one copy changed", mine: [rename("s2", "Garden")], theirs: [], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "a heading renamed in one copy and emptied in the other", mine: [rename("s2", "Garden")], theirs: [rename("s2", " ")], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "a heading renamed in one copy and deleted in the other", mine: [rename("s2", "Garden")], theirs: [unhead("s2")], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "a heading left alone in one copy and deleted in the other", mine: [], theirs: [unhead("s2")], layout: ["Kitchen@a"], cards: [] },
  { name: "a new heading whose beat the other copy deleted", mine: [add("n1", "Garden", "d")], theirs: [cut("d")], layout: ["Kitchen@a", "Attic@c", "Garden@d"], cards: [] },
  { name: "a new heading on two beats of which the other copy deleted one", mine: [add("n1", "Garden", "b")], theirs: [cut("b")],
    layout: ["Kitchen@a", "Garden@b", "Attic@c"], cards: [] },
  { name: "a renamed heading whose beats the other copy deleted", mine: [rename("s2", "Garden")], theirs: [cut("c", "d")], layout: ["Kitchen@a", "Garden@c"], cards: [] },
  { name: "an unchanged heading whose beats the other copy deleted", mine: [], theirs: [cut("c", "d")], layout: ["Kitchen@a"], cards: [] },
  { name: "a new heading whose only beat the other copy moved into the next scene", mine: [add("n1", "Garden", "b")], theirs: [order("a", "c", "b", "d")],
    layout: ["Kitchen@a", "Garden@b", "Attic@c"], cards: [] },
  { name: "two new headings on one beat", mine: [add("n1", "Garden", "b")], theirs: [add("n2", "Porch", "b")],
    layout: ["Kitchen@a", "Porch@b", "Attic@c"], cards: ["Porch · Scene name = Garden"], swapped: { layout: ["Kitchen@a", "Garden@b", "Attic@c"], cards: ["Garden · Scene name = Porch"] } },
  { name: "two new headings of one name on one beat", mine: [add("n1", "Garden", "b")], theirs: [add("n2", "Garden", "b")],
    layout: ["Kitchen@a", "Garden@b", "Attic@c"], cards: [] }
];

for (const c of CASES) test("typed names: " + c.name, () => {
  const mine = changed(...c.mine), theirs = changed(...c.theirs);
  const merged = settles(BASE, mine, theirs, "as given"), swapped = settles(BASE, theirs, mine, "swapped");
  assert.deepEqual({ layout: layout(merged), cards: cards(merged) }, { layout: c.layout, cards: c.cards });
  assert.deepEqual({ layout: layout(swapped), cards: cards(swapped) }, c.swapped ?? { layout: c.layout, cards: c.cards }, "swapped");
});

test("typed names: with no common version a heading named differently keeps mine on a card", () => {
  const merged = settles(null, changed(rename("s2", "Garden")), changed(rename("s2", "Porch")), "no base");
  assert.deepEqual([layout(merged), cards(merged)], [["Kitchen@a", "Porch@c"], ["Porch · Scene name = Garden"]]);
});

test("typed names: a heading renamed again after a merge follows the later name and adds no card", () => {
  const first = merge(BASE, changed(rename("s2", "Garden")), changed(rename("s2", "Porch"))), later = copy(first);
  later.sections = scenes(later).map(scene => scene.id === "s2" ? { ...scene, name: "Cellar" } : scene);
  for (const next of [merge(first, later, first), merge(first, first, later)]) {
    assert.deepEqual([layout(next), cards(next)], [["Kitchen@a", "Cellar@c"], ["Porch · Scene name = Garden"]]);
  }
});

test("typed names: headings over archived beats keep both names", () => {
  const base: Script = { ...copy(BASE), hidden: ["d"] };
  const mine = copy(base), theirs = copy(base);
  rename("s2", "Garden")(mine);
  rename("s2", "Porch")(theirs);
  const merged = settles(base, mine, theirs, "archived");
  assert.deepEqual([layout(merged), cards(merged)], [["Kitchen@a", "Porch@c"], ["Porch · Scene name = Garden"]]);
  assert.deepEqual([merged.rows.map(row => row.id), archivedBeats(merged).map(row => row.id)], [["a", "b", "c"], ["d"]]);

  const all = settles(BASE, mine, { ...copy(BASE), hidden: ["c", "d"] }, "the other copy archived the scene");
  assert.deepEqual([all.rows.map(row => row.id), archivedBeats(all).map(row => row.id)], [["a", "b"], ["c", "d"]]);
  assert.ok(JSON.stringify(archivedBeats(all)).includes("Garden"), "the archived scene keeps the new name");
});

const reword = (id: string): Change => script => { script.reworded = { ...script.reworded, [id]: "New words" }; };

test("typed names: a deleted beat stays deleted when a reworded beat already keeps its scene", () => {
  for (const [one, other, rows] of [
    [changed(rename("s2", "Garden"), reword("d")), changed(cut("c", "d")), ["a", "b", "d"]],
    [changed(rename("s2", "Garden"), cut("d")), changed(cut("c"), reword("d")), ["a", "b", "d"]]
  ] as const) for (const [mine, theirs] of [[one, other], [other, one]] as const) {
    const merged = settles(BASE, mine, theirs, "reworded");
    assert.deepEqual([merged.rows.map(row => row.id), layout(merged), cards(merged)], [rows, ["Kitchen@a", "Garden@d"], []]);
  }
});

test("typed names: the Opening heading that moving a scene makes brings nothing back and makes no card", () => {
  const base: Script = { ...copy(BASE), scenes: [{ id: "s2", name: "Attic", firstSceneId: "c" }] };
  const moved: Script = { ...copy(base), beats: ["c", "d", "a", "b"], scenes: [...copy(base.scenes), { id: "n1", name: "Opening", firstSceneId: "a" }] };
  const deleted: Script = { ...copy(base), beats: ["c", "d"] };
  const typed: Script = { ...copy(moved), scenes: [...copy(base.scenes), { id: "n2", name: "Garden", firstSceneId: "a" }] };
  for (const [mine, theirs] of [[moved, deleted], [deleted, moved]] as const) {
    const merged = settles(base, mine, theirs, "opening");
    assert.deepEqual([merged.rows.map(row => row.id), layout(merged), cards(merged)], [["c", "d"], ["Attic@c"], []]);
  }
  for (const [mine, theirs] of [[moved, typed], [typed, moved]] as const) {
    const merged = settles(base, mine, theirs, "opening beside a typed name");
    assert.deepEqual([layout(merged), cards(merged)], [["Attic@c", "Garden@a"], []]);
  }
  const plain: Script = { ...copy(BASE), scenes: [], beats: ["a", "b"] };
  const above: Script = { ...copy(plain), scenes: [{ id: "n1", name: "Opening", firstSceneId: "a" }] };
  const turned: Script = { ...copy(plain), beats: ["b", "a"], scenes: [{ id: "n2", name: "Garden", firstSceneId: "b" }] };
  for (const [mine, theirs] of [[above, turned], [turned, above]] as const) {
    const merged = settles(plain, mine, theirs, "opening over a typed name");
    assert.deepEqual([scenes(merged).map(scene => scene.name), cards(merged)], [["Garden"], []]);
  }
});

const OTHER = (name: string) => ({ field: "notes", value: "Other name: " + name });

test("typed names: a tag renamed in both copies keeps the other name with its unmerged edits, and settles", () => {
  for (const base of [BASE, null]) {
    const mine = changed(retag("Teapot")), theirs = changed(retag("Samovar"));
    const merged = settles(base, mine, theirs, "tag"), swapped = settles(base, theirs, mine, "tag swapped");
    assert.deepEqual(tags(merged).map(tag => [tag.name, tag.unmergedEdits]), [["Samovar", [OTHER("Teapot")]]]);
    assert.deepEqual(tags(swapped).map(tag => [tag.name, tag.unmergedEdits]), [["Teapot", [OTHER("Samovar")]]]);
  }
});

test("typed names: a tag's notes edited on both sides stay beside its other name", () => {
  const merged = merge(BASE, changed(retag("Teapot", "Blue")), changed(retag("Samovar", "Brass")));
  assert.deepEqual(tags(merged).map(tag => [tag.name, tag.notes, new Set(tag.unmergedEdits?.map(edit => edit.value))]),
    [["Samovar", "Brass", new Set(["Other name: Teapot", "Blue"])]]);
});

test("typed names: a tag renamed once, alike or only in case or spaces gets no note", () => {
  for (const [mine, theirs, live] of [["Teapot", "Kettle", "Teapot"], ["Kettle", "Teapot", "Teapot"], ["Teapot", "Teapot", "Teapot"],
    ["teapot", "Teapot", "Teapot"], ["Tea  pot", "Tea pot", "Tea pot"], ["kettle", "Teapot", "Teapot"], ["Teapot", "kettle", "Teapot"], ["Teapot", "Kettle ", "Teapot"], ["kettle", "KETTLE", "KETTLE"]] as const) {
    const merged = merge(BASE, changed(retag(mine)), changed(retag(theirs)));
    assert.deepEqual(tags(merged).map(tag => [tag.name.replace(/\s+/g, " "), tag.unmergedEdits]), [[live, undefined]], mine + " / " + theirs);
  }
});

test("typed names: no seeded pair of edits loses a heading or a tag name, and merging again adds no card", () => {
  let seed = 224001;
  const random = (n: number): number => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 0x100000000 * n); };
  for (let trial = 0; trial < 2000; trial++) {
    let serial = 0;
    const beats = Array.from({ length: 2 + random(7) }, (_, i) => "r" + String(i));
    const base: Script = { beats, tags: copy(BASE.tags),
      scenes: beats.filter(() => random(3) === 0).map((id, i) => ({ id: "s" + String(i), name: "Old " + String(i), firstSceneId: id })) };
    const edit = (who: string): { side: Script; typed: string[] } => {
      const side = copy(base);
      for (let i = 0, count = 1 + random(4); i < count; i++) {
        const action = random(6), beat = side.beats[random(side.beats.length)] as string, scene = side.scenes[random(side.scenes.length || 1)];
        const name = who + String(serial++);
        if (action === 0 && scene) scene.name = name;
        else if (action === 1 && !side.scenes.some(item => item.firstSceneId === beat)) side.scenes.push({ id: "n" + name, name, firstSceneId: beat });
        else if (action === 2 && scene) side.scenes = side.scenes.filter(item => item !== scene);
        else if (action === 3 && side.beats.length > 1) cut(beat)(side);
        else if (action === 4 && !side.scenes.some(item => item.firstSceneId === beat)) {
          const rest = side.beats.filter(id => id !== beat);
          rest.splice(random(rest.length + 1), 0, beat);
          side.beats = rest;
        } else if (action === 5) retag(name)(side);
      }
      return { side, typed: side.scenes.map(item => item.name).filter(name => !name.startsWith("Old")) };
    };
    const mine = edit("Mine"), theirs = edit("Theirs");
    const label = "trial " + String(trial) + " " + JSON.stringify({ base, mine: mine.side, theirs: theirs.side });
    const kept = (doc: MergeDoc, when: string) => {
      const found = names(doc), tag = JSON.stringify(tags(doc));
      for (const name of [...mine.typed, ...theirs.typed]) assert.ok(found.includes(name), name + " is lost " + when + ", " + label);
      for (const side of [mine.side, theirs.side]) {
        const name = side.tags[0]?.name ?? "";
        if (name !== "Kettle") assert.ok(tag.includes(name), name + " is lost " + when + ", " + label);
      }
    };
    const merged = merge(base, mine.side, theirs.side);
    kept(merged, "at once");
    assert.deepEqual(cards(merge(base, mine.side, base)), [], "a one-sided change makes no card, " + label);
    for (const again of [merge(base, merged, mine.side), merge(base, mine.side, merged), merge(base, merged, theirs.side), merge(base, theirs.side, merged)]) {
      kept(again, "after merging again");
      assert.equal(cards(again).length, cards(merged).length, "merging again adds a card, " + label +
        JSON.stringify([merged, again].map(doc => [doc.rows.map(row => row.id), layout(doc), cards(doc)])));
    }
  }
});
