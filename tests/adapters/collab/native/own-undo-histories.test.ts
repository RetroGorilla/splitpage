import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { anchor, open, receive } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const RUNS = Number(process.env.UNDO_HISTORIES ?? 60);
const IDS = [[2001, 3002], [3001, 2002]] as const;
type Side = "1" | "2";
type Pick = (count: number) => number;
type Direction = "undo" | "redo";

const propsOf = (side: Side) => ["Cup", "Hat", "Map"].map(name => ({ id: name + side, name: name + side }));
const SIDES = ["1", "2"] as const;
const BASE = documentToFormat4(migrateRows({
  schema: 2, title: "Histories", docId: "own-undo", targetSeconds: 300, people: [1, 2, 3, 4].map(at => ({ id: "p" + at, name: "Person " + at })),
  rows: SIDES.map(side => ({ id: "b" + side, audioText: "start" + side, lengthSeconds: 10, paragraphStart: true })),
  productionTags: SIDES.flatMap(side => propsOf(side).map(item => ({ ...item, cat: "prop", ...(item.name.startsWith("Cup") && { path: "C:/start" }) }))),
  brollShots: SIDES.map(side => ({ id: "s" + side, name: "shot" + side, notes: "old", owner: "p1", props: propsOf(side) }))
}), cells);

const beat = (s: Session, side: Side) => s.document().rows.find(row => row.id === "b" + side);
const shot = (s: Session, side: Side) => s.document().brollShots.find(one => one.id === "s" + side);
const cup = (s: Session, side: Side) => s.document().productionTags.find(tag => tag?.name === "Cup" + side);
const propNames = (s: Session, side: Side) => (shot(s, side)?.props as { id: string; name: string }[] | undefined ?? []).map(({ name }) => name);

interface Place {
  readonly read: (s: Session, side: Side) => unknown;
  readonly write: (s: Session, side: Side, turn: number, clears: boolean) => { readonly kind: string };
}
const beatField = (field: "lengthSeconds" | "paragraphStart", next: (turn: number, clears: boolean, now: unknown) => unknown): Place => ({
  read: (s, side) => beat(s, side)?.[field],
  write(s, side, turn, clears) {
    const target = { kind: "beat", id: "b" + side, field } as const, value = next(turn, clears, beat(s, side)?.[field]);
    return value === undefined ? s.commands.clearField(target) : s.commands.setField(target, value);
  }
});
const shotField = (field: "notes" | "owner", value: (turn: number) => string): Place => ({
  read: (s, side) => shot(s, side)?.[field],
  write: (s, side, turn, clears) => s.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["s" + side], fields: { [field]: clears ? "" : value(turn) } })
});
const PLACES: Readonly<Record<string, Place>> = {
  length: beatField("lengthSeconds", (turn, clears) => clears ? undefined : 20 + turn),
  paragraph: beatField("paragraphStart", (_turn, _clears, now) => now ? undefined : true),
  target: { read: s => s.document().targetSeconds, write: (s, _side, turn, clears) => s.commands.setMeta({ field: "targetSeconds", value: clears ? null : 400 + turn }) },
  path: {
    read: (s, side) => cup(s, side)?.path,
    write: (s, side, turn, clears) => s.commands.changeRegistry({ kind: "set", collection: "tags", ids: [cup(s, side)?.id ?? ""], fields: { path: clears ? "" : "D:/" + turn } })
  },
  prop: {
    read: (s, side) => propNames(s, side).includes("Hat" + side),
    write(s, side) {
      const prop = (shot(s, side)?.props as { id: string; name: string }[]).find(({ name }) => name === "Hat" + side);
      return s.commands.changeRegistry(prop ? { kind: "removeProp", id: "s" + side, prop: prop.id } : { kind: "addProp", id: "s" + side, prop: "Hat" + side });
    }
  },
  notes: shotField("notes", turn => "note " + turn),
  owner: shotField("owner", turn => "p" + (1 + turn % 4))
};
const NAMES = Object.keys(PLACES);
const read = (s: Session, side: Side, name: string) => PLACES[name]?.read(s, side) || null;
const words = (s: Session, side: Side) => String(beat(s, side)?.audioText ?? "");
const view = (s: Session) => JSON.stringify(SIDES.map(side => [words(s, side), propNames(s, side), ...NAMES.map(name => read(s, side, name))]));

function type(s: Session, side: Side, turn: number, pick: Pick): { readonly kind: string } {
  const length = words(s, side).length, from = pick(length + 1), to = pick(3) ? from : Math.min(length, from + 1 + pick(4));
  return s.commands.typeText(anchor(s, from, to, "b" + side), String.fromCharCode((s.ydoc.clientID % 2 ? 0x4e00 : 0x5e00) + turn), {});
}
function pressAll(s: Session, direction: Direction): number {
  let usedUp = 0;
  for (;;) {
    const outcome = s.commands[direction](), spent = "spent" in outcome && !!outcome.spent;
    if (spent) usedUp++;
    if (outcome.kind !== "written" && !spent) return usedUp;
  }
}
function meet(ann: Session, ben: Session, annFirst: boolean, about: string): void {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  receive(second, first.encodeState());
  receive(first, second.encodeState());
  assert.deepEqual(ann.document(), ben.document(), about);
}

function eachRun(offset: number, body: (run: number, pick: Pick, ids: readonly [number, number]) => void): void {
  for (let run = 1; run <= RUNS; run++) {
    const rand = prng(offset + run);
    body(run, count => Math.floor(rand() * count), IDS[run % 2 as 0 | 1]);
  }
}

function randomTurn(s: Session, side: Side, turn: number, pick: Pick, names = NAMES): void {
  const act = pick(10);
  if (act < 3) s.commands.undo();
  else if (act === 3) s.commands.redo();
  else if (act === 4) assert.match(type(s, side, turn, pick).kind, /^(written|unchanged)$/);
  else assert.match(PLACES[names[pick(names.length)] ?? "length"]?.write(s, side, turn, !pick(2)).kind ?? "", /^(written|unchanged)$/);
  s.stopCapturing();
}

test("working alone, undoing everything returns to the start and redoing everything to the end", () => {
  eachRun(0, (run, pick, [id]) => {
    const s = open(BASE, id), start = view(s);
    for (let turn = 0; turn < 24; turn++) randomTurn(s, "1", turn, pick);
    pressAll(s, "redo");
    const end = view(s);
    assert.equal(pressAll(s, "undo"), 0, "no press is used up without a change, run " + run);
    assert.equal(view(s), start, "run " + run);
    pressAll(s, "redo");
    assert.equal(view(s), end, "run " + run);
    s.close();
  });
});

test("two people in beats of their own each get back to their start and end, and neither touches the other's beat", () => {
  eachRun(10_000, (run, pick, [annId, benId]) => {
    const ann = open(BASE, annId), ben = open(BASE, benId), start = view(ann), about = "run " + run;
    for (let turn = 0; turn < 30; turn++) {
      const [who, side, other] = pick(2) ? [ann, "1", 1] as const : [ben, "2", 0] as const;
      const theirs = () => JSON.stringify((JSON.parse(view(who)) as unknown[][])[other]?.filter((_, at) => at !== 2 + NAMES.indexOf("target")));
      const before = theirs();
      randomTurn(who, side, turn, pick, side === "1" ? NAMES : NAMES.filter(name => name !== "target"));
      assert.equal(theirs(), before, about);
      if (pick(3)) meet(ann, ben, !!pick(2), about);
    }
    for (const direction of ["redo", "undo", "redo"] as const) {
      meet(ann, ben, true, about);
      const end = view(ann);
      pressAll(ann, direction);
      pressAll(ben, direction);
      meet(ann, ben, false, about);
      if (direction === "undo") {
        assert.equal(view(ann), start, about);
        pressAll(ann, "redo");
        pressAll(ben, "redo");
        meet(ann, ben, true, about);
        assert.equal(view(ann), end, about);
      }
    }
    ann.close();
    ben.close();
  });
});

interface Write { readonly by: Session | null; readonly value: unknown }
interface Step { readonly entry: number | null; readonly place: string | null; readonly before: Write; readonly after: Write }
interface Person { readonly undo: Step[]; readonly redo: Step[] }

// why: the expected result comes from who wrote what, and from the steps a press used up, never from the stored values
function follow(ann: Session, ben: Session) {
  const shown = new Map<string, Write>(NAMES.map(name => [name, { by: null, value: read(ann, "1", name) }]));
  const broughtBackByOther = new Set<Write>(), people = new Map<Session, Person>([ann, ben].map(who => [who, { undo: [], redo: [] }]));
  const trail: string[] = [], nameOf = (who: Session) => who === ann ? "Ann" : "Ben";

  function write(who: Session, place: string | null, act: () => { readonly kind: string }): void {
    const kind = act().kind;
    who.stopCapturing();
    assert.match(kind, /^(written|unchanged)$/);
    if (kind !== "written") return;
    const none = { by: null, value: null }, before = place ? shown.get(place) ?? none : none, written = { by: who, value: place && read(who, "1", place) };
    const { undo, redo } = people.get(who) as Person;
    undo.push({ entry: who.latestUndoEntry(), place, before, after: written });
    redo.length = 0;
    if (place) shown.set(place, written);
    trail.push(`${nameOf(who)} ${place ?? "words"}=${String(written.value)}`);
  }

  function press(who: Session, direction: Direction): boolean {
    const stacks = people.get(who) as Person, from = stacks[direction], to = stacks[direction === "undo" ? "redo" : "undo"];
    const { kind } = who.commands[direction](), top = direction === "undo" ? who.latestUndoEntry() : who.undoMarks.nextRedo();
    trail.push(`${nameOf(who)} ${direction}`);
    const about = () => trail.join(", ");
    let ended = false;
    while (from.length && from.at(-1)?.entry !== top) {
      const step = from.pop() as Step, { place } = step;
      assert.ok(!ended, "a press goes no further than the step it takes back: " + about());
      const last = !from.length || from.at(-1)?.entry === top, [mine, next] = direction === "undo" ? [step.after, step.before] : [step.before, step.after];
      // why: one's own value that the other person's press brought back is stored as theirs, and then may stay
      const stays = !place || shown.get(place) !== mine || (broughtBackByOther.has(mine) && read(who, "1", place) === (mine.value || null));
      if (stays) {
        if (last && kind === "written") to.push(step);
        continue;
      }
      shown.set(place, next);
      if (next.by !== who) broughtBackByOther.add(next);
      to.push(step);
      ended = true;
    }
    for (const name of NAMES) assert.equal(read(who, "1", name), shown.get(name)?.value || null, `${name} after ${about()}`);
    return kind === "written" || from.length > 0;
  }
  return { write, press, trail };
}

test("two people on the same values: a press takes back only the presser's own change, and never one the other wrote or cleared", () => {
  eachRun(20_000, (run, pick, [annId, benId]) => {
    const ann = open(BASE, annId), ben = open(BASE, benId), history = follow(ann, ben);
    for (let turn = 0; turn < 30; turn++) {
      const who = pick(2) ? ann : ben, act = pick(10), name = NAMES[pick(NAMES.length)] ?? "length";
      if (act < 3) history.press(who, "undo");
      else if (act === 3) history.press(who, "redo");
      else if (act === 4) history.write(who, null, () => type(who, "1", turn, pick));
      else history.write(who, name, () => PLACES[name]?.write(who, "1", turn, !pick(2)) ?? { kind: "missing" });
      meet(ann, ben, !!pick(2), `run ${run}: ${history.trail.join(", ")}`);
    }
    for (const who of [ann, ben]) {
      while (history.press(who, "undo")) meet(ann, ben, true, "run " + run);
      meet(ann, ben, false, "run " + run);
    }
    ann.close();
    ben.close();
  });
});

test("two people on the same values who meet only now and then: no press replaces a value the other wrote, and the copies agree", () => {
  const places = ["length", "target", "path", "notes"];
  eachRun(30_000, (run, pick, [annId, benId]) => {
    const ann = open(BASE, annId), ben = open(BASE, benId), writers = new Map<string, Session>();
    const press = (who: Session) => {
      const before = places.map(name => read(who, "1", name));
      const { kind } = who.commands.undo();
      for (const [at, name] of places.entries()) {
        const writer = writers.get(name + before[at]);
        if (writer && writer !== who) assert.equal(read(who, "1", name), before[at], "run " + run);
      }
      return kind === "written";
    };
    for (let turn = 0; turn < 30; turn++) {
      const who = pick(2) ? ann : ben, name = places[pick(places.length)] ?? "length", act = pick(10);
      if (act < 3) press(who);
      else if (act === 3) who.commands.redo();
      else if (PLACES[name]?.write(who, "1", turn, !pick(3)).kind === "written") {
        who.stopCapturing();
        if (read(who, "1", name)) writers.set(name + read(who, "1", name), who);
      }
      if (!pick(3)) meet(ann, ben, !!pick(2), "run " + run);
    }
    meet(ann, ben, true, "run " + run);
    for (const who of [ann, ben]) while (press(who)) meet(ann, ben, !!pick(2), "run " + run);
    ann.close();
    ben.close();
  });
});
