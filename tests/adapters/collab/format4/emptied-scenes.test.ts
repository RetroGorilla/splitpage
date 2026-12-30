import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { scenesInOrder } from "../../../../src/core/document/scenes.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "../native/helpers.ts";
import { anchor, open, receive, written } from "../native/restore-harness.ts";
import type { RestoreTestSession as Session } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const START = documentToFormat4(migrateRows({
  schema: 5, title: "Script", docId: "emptied-scenes",
  rows: [{ id: "A", audioText: "alpha" }, { id: "K", audioText: "kitchen" }, { id: "G", audioText: "garden" }, { id: "Z", audioText: "zulu" }],
  sections: [{ id: "HA", name: "Intro", firstSceneId: "A" }, { id: "HK", name: "Kitchen", firstSceneId: "K" }, { id: "HG", name: "Garden", firstSceneId: "G" }]
}), cells);

function people(t: TestContext, annId: number, benId: number) {
  const ann = open(START, annId), ben = open(START, benId);
  t.after(() => { ann.close(); ben.close(); });
  return { ann, ben };
}
type Change = (session: Session) => void;
const removeBeat = (id: string): Change => session => { written(session.commands.removeRows([id])); };
const removeKitchen = removeBeat("K");
const removeGarden: Change = session => { written(session.commands.removeHeading("HG")); };
const undo: Change = session => { written(session.commands.undo()); };
const kitchenArchived = { kind: "editor-beat", id: "K", field: "beatArchived" } as const;

function shown(session: Session) {
  const document = session.document(), starts = new Map(scenesInOrder(document)?.map(scene => [scene.firstSceneId, scene.name]));
  return document.rows.map(row => (starts.has(row.id) ? "[" + starts.get(row.id) + "] " : "") + row.audioText).join(" ");
}
const FULL = "[Intro] alpha [Kitchen] kitchen [Garden] garden zulu";
const JOINED = "[Intro] alpha garden zulu";
const RETURNED = "[Intro] alpha garden zulu [Kitchen] kitchen";

function quiet(session: Session, update: Uint8Array) {
  let sent = 0;
  const stop = session.subscribeLocalUpdates(() => { sent++; });
  receive(session, update);
  session.document();
  stop();
  assert.equal(sent, 0, "taking in a co-writer's change writes nothing back");
}
function meet(ann: Session, ben: Session, annFirst: boolean, expected?: string) {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  quiet(second, first.encodeState());
  quiet(first, second.encodeState());
  quiet(second, first.encodeState());
  assert.deepEqual(ann.document(), ben.document());
  const fresh = open(ann.encodeState(), 9001);
  try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
  if (expected !== undefined) assert.equal(shown(ann), expected);
}
function everyOrder(t: TestContext, run: (ann: Session, ben: Session, meet: (expected?: string) => void) => void) {
  for (const [annId, benId] of [[2001, 3001], [3001, 2001]] as const) for (const annFirst of [true, false]) {
    const { ann, ben } = people(t, annId, benId);
    run(ann, ben, expected => { meet(ann, ben, annFirst, expected); });
  }
}

const MEANWHILE: readonly (readonly [string, Change, string, string])[] = [
  ["types in that beat", ben => { written(ben.commands.typeText(anchor(ben, 7, 7, "K"), " table", {})); },
    "[Intro] alpha [Kitchen]  table [Garden] garden zulu", "[Intro] alpha [Kitchen] kitchen table [Garden] garden zulu"],
  ["adds a beat below it", ben => { written(ben.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")); },
    "[Intro] alpha [Kitchen] sink [Garden] garden zulu", "[Intro] alpha [Kitchen] kitchen sink [Garden] garden zulu"],
  ["moves a beat into that scene", ben => { written(ben.commands.moveBlocks([{ kind: "beat", id: "Z" }], { kind: "beat", id: "K" })); },
    "[Intro] alpha [Kitchen] zulu [Garden] garden", "[Intro] alpha [Kitchen] zulu kitchen [Garden] garden"],
  ["adds a beat to the next scene", ben => { written(ben.commands.insertAdjacentBeat("G", "above", undefined, undefined, "gate")); },
    "[Intro] alpha [Garden] gate garden zulu", "[Intro] alpha [Kitchen] kitchen [Garden] gate garden zulu"]
];
for (const [what, change, merged, undone] of MEANWHILE) test(`one person deletes a scene's only beat while another ${what}: no shown scene loses its name, and Undo brings the beat back into its scene`, t => {
  everyOrder(t, (ann, ben, meet) => {
    change(ben);
    removeKitchen(ann);
    meet(merged);
    undo(ann);
    meet(undone);
  });
});

test("two people delete a scene's only beat at once: the scene has its name whenever the beat is back", t => {
  everyOrder(t, (ann, ben, meet) => {
    removeKitchen(ann);
    removeKitchen(ben);
    meet("[Intro] alpha [Garden] garden zulu");
    undo(ann);
    meet(FULL);
    undo(ben);
    meet();
    assert.match(shown(ann), /^\[Intro\] alpha \[Kitchen\] \w+ \[Garden\] garden zulu$/);
  });
});

test("one person deletes a scene's only beat while another removes the header below", t => {
  everyOrder(t, (ann, ben, meet) => {
    removeGarden(ben);
    removeKitchen(ann);
    meet();
    undo(ann);
    meet("[Intro] alpha [Kitchen] kitchen garden zulu");
  });
});

test("one person empties a scene and removes the header below while another adds a beat to it: the beat stays where it stood, in the scene above", t => {
  everyOrder(t, (ann, ben, meet) => {
    removeKitchen(ann);
    removeGarden(ann);
    written(ben.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink"));
    meet("[Intro] alpha sink garden zulu");
    undo(ann);
    meet("[Intro] alpha [Kitchen] sink [Garden] garden zulu");
  });
});

test("two people each delete one of a scene's last beats: the header below joins the scene above, and one Undo brings back beat and name", t => {
  everyOrder(t, (ann, ben, meet) => {
    const sink = written(ann.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")).created;
    meet();
    removeKitchen(ann);
    removeBeat(sink)(ben);
    meet("[Intro] alpha [Garden] garden zulu");
    removeGarden(ben);
    meet(JOINED);
    undo(ann);
    meet(RETURNED);
    undo(ben);
    meet(FULL);
    undo(ben);
    meet("[Intro] alpha [Kitchen] kitchen sink [Garden] garden zulu");
  });
});

test("two people remove the header below an emptied scene at once: the scene stays hidden and comes back once", t => {
  everyOrder(t, (ann, ben, meet) => {
    removeKitchen(ann);
    meet();
    removeGarden(ann);
    removeGarden(ben);
    meet(JOINED);
    undo(ann);
    meet();
    undo(ann);
    meet();
    assert.equal(shown(ann).split("[Kitchen] kitchen").length, 2);
  });
});

test("a co-writer's Undo of a deletion or an archive finds the scene after the header below was removed", t => {
  for (const hide of [removeKitchen, (ann: Session) => { written(ann.commands.setField(kitchenArchived, true)); }]) everyOrder(t, (ann, ben, meet) => {
    hide(ann);
    meet();
    removeGarden(ben);
    meet(JOINED);
    undo(ann);
    meet(RETURNED);
  });
});

test("an archived beat is restored into its scene after the header below was removed, also after reopening", t => {
  const { ann } = people(t, 2001, 3001);
  written(ann.commands.setField(kitchenArchived, true));
  removeGarden(ann);
  assert.equal(shown(ann), JOINED);
  const file = open(documentToFormat4(JSON.parse(JSON.stringify(ann.document())) as Parameters<typeof documentToFormat4>[0], cells), 4001);
  t.after(() => { file.close(); });
  for (const session of [ann, file]) {
    assert.equal(shown(session), JOINED);
    written(session.commands.clearField(kitchenArchived));
    assert.equal(shown(session), RETURNED);
  }
});

test("a beat put back from history returns to its hidden scene, wherever that stands", t => {
  for (const [between, expected] of [
    [() => {}, FULL],
    [removeGarden, RETURNED]
  ] as const) everyOrder(t, (ann, ben, meet) => {
    const saved = ann.historyOutline().flatMap(entry => "beat" in entry && entry.beat.id === "K" ? [entry.beat] : [])[0];
    assert.ok(saved);
    removeKitchen(ann);
    meet();
    between(ben);
    meet();
    written(ann.commands.putBack(saved));
    meet(expected);
  });
});

const moveKitchen: Change = session => { written(session.commands.moveBlocks([{ kind: "beat", id: "K" }], null)); };
const MOVED = "[Intro] alpha [Garden] garden zulu kitchen";
const savedKitchen = (session: Session) => {
  const saved = session.historyOutline().flatMap(entry => "beat" in entry && entry.beat.id === "K" ? [entry.beat] : [])[0];
  assert.ok(saved);
  return saved;
};
const cutScene = (scene: string, beat: string, left: string): Change => session => {
  const order = left.split(" ").map(id => ({ kind: id.startsWith("H") ? "heading" as const : "beat" as const, id }));
  assert.equal(session.commands.writerEdit({ order, create: [], splices: [], marks: [], removeBeats: [beat], removeHeadings: [scene],
    removeComments: [], paragraphs: [], stamped: [] }, { by: "Ann", at: "2026-12-29T00:00:00.000Z" }).kind, "written");
};

test("an archived beat is restored into its scene after the scene's last shown beat was moved out, also after reopening", t => {
  const { ann } = people(t, 2001, 3001);
  const kettle = written(ann.commands.insertAdjacentBeat("K", "above", undefined, undefined, "kettle")).created;
  const archived = { kind: "editor-beat", id: kettle, field: "beatArchived" } as const;
  written(ann.commands.setField(archived, true));
  moveKitchen(ann);
  assert.equal(shown(ann), MOVED);
  const file = open(documentToFormat4(JSON.parse(JSON.stringify(ann.document())) as Parameters<typeof documentToFormat4>[0], cells), 4001);
  t.after(() => { file.close(); });
  for (const session of [ann, file]) {
    assert.equal(shown(session), MOVED);
    written(session.commands.clearField(archived));
    assert.equal(shown(session), "[Intro] alpha [Kitchen] kettle [Garden] garden zulu kitchen");
  }
});

test("one person moves a scene's only beat out while another adds a beat to it: the scene keeps its name, and Undo brings the beat back", t => {
  everyOrder(t, (ann, ben, meet) => {
    written(ben.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink"));
    moveKitchen(ann);
    meet("[Intro] alpha [Kitchen] sink [Garden] garden zulu kitchen");
    undo(ann);
    meet("[Intro] alpha [Kitchen] kitchen sink [Garden] garden zulu");
  });
});

test("a beat put back from history returns to the scene it was moved out of", t => {
  everyOrder(t, (ann, ben, meet) => {
    const saved = savedKitchen(ann);
    moveKitchen(ann);
    meet(MOVED);
    written(ben.commands.putBack(saved));
    meet("[Intro] alpha [Kitchen] kitchen [Garden] garden zulu kitchen");
  });
});

test("a scene emptied by a move takes no beats when the header below it is removed or a beat is dropped above that header", t => {
  everyOrder(t, (ann, ben, meet) => {
    moveKitchen(ann);
    meet(MOVED);
    written(ben.commands.moveBlocks([{ kind: "beat", id: "K" }], { kind: "heading", id: "HG" }));
    meet("[Intro] alpha kitchen [Garden] garden zulu");
    removeGarden(ann);
    meet("[Intro] alpha kitchen garden zulu");
  });
});

test("a move undone after a co-writer removed the header below brings the beat back into its scene, however the scene was emptied", t => {
  for (const other of [false, true]) everyOrder(t, (ann, ben, meet) => {
    const sink = other ? written(ben.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")).created : "";
    meet();
    moveKitchen(ann);
    meet();
    if (sink) removeBeat(sink)(ben);
    meet(MOVED);
    removeGarden(ben);
    meet("[Intro] alpha garden zulu kitchen");
    undo(ann);
    meet(RETURNED);
    written(ann.commands.redo());
    meet("[Intro] alpha garden zulu kitchen");
    undo(ann);
    undo(ben);
    meet(FULL);
  });
});

test("a move undone while a co-writer removes the header below brings the beat back into its scene", t => {
  everyOrder(t, (ann, ben, meet) => {
    moveKitchen(ann);
    meet(MOVED);
    removeGarden(ben);
    undo(ann);
    meet(RETURNED);
  });
});

test("a move undone after two headers below were removed one after the other brings the beat back into its scene", t => {
  everyOrder(t, (ann, ben, meet) => {
    written(ben.commands.createHeading(anchor(ben, 0, 0, "Z"), "HS", "Shed"));
    meet("[Intro] alpha [Kitchen] kitchen [Garden] garden [Shed] zulu");
    written(ann.commands.moveBlocks([{ kind: "beat", id: "K" }], { kind: "beat", id: "A" }));
    meet();
    removeGarden(ben);
    meet();
    written(ben.commands.removeHeading("HS"));
    meet("[Intro] kitchen alpha garden zulu");
    undo(ann);
    meet(RETURNED);
  });
});

test("a beat moved into a scene and deleted there stays in it after both are undone, until the header below is back", t => {
  everyOrder(t, (ann, ben, meet) => {
    written(ann.commands.moveBlocks([{ kind: "beat", id: "Z" }], { kind: "beat", id: "K" }));
    written(ann.commands.removeRows(["Z", "K"]));
    meet("[Intro] alpha [Garden] garden");
    removeGarden(ben);
    meet("[Intro] alpha garden");
    undo(ann);
    undo(ann);
    meet("[Intro] alpha garden [Kitchen] zulu kitchen");
    undo(ben);
    meet(FULL);
  });
});

test("a beat put back from history returns to its own scene when the beat beside it was moved to another", t => {
  everyOrder(t, (ann, ben, meet) => {
    const sink = written(ann.commands.insertAdjacentBeat("K", "below", undefined, undefined, "sink")).created;
    meet();
    const saved = savedKitchen(ann);
    removeKitchen(ann);
    written(ben.commands.moveBlocks([{ kind: "beat", id: sink }], null));
    meet("[Intro] alpha [Garden] garden zulu sink");
    written(ann.commands.putBack(saved));
    meet("[Intro] alpha [Kitchen] kitchen [Garden] garden zulu sink");
  });
});

test("one person moves a scene's only beat out while another removes the header below: the emptied scene shows over the beats that header had", t => {
  everyOrder(t, (ann, ben, meet) => {
    moveKitchen(ann);
    removeGarden(ben);
    meet("[Intro] alpha [Kitchen] garden zulu kitchen");
    undo(ben);
    meet(MOVED);
  });
});

test("a beat put back after its scene was cut in Write stands where that scene was, never above the first scene", t => {
  everyOrder(t, (ann, ben, meet) => {
    const saved = savedKitchen(ann);
    cutScene("HK", "K", "HA A HG G Z")(ann);
    meet("[Intro] alpha [Garden] garden zulu");
    written(ben.commands.putBack(saved));
    meet("[Intro] alpha kitchen [Garden] garden zulu");
  });
  const { ann } = people(t, 2001, 3001);
  const saved = savedKitchen(ann);
  cutScene("HK", "K", "HA A HG G Z")(ann);
  cutScene("HA", "A", "HG G Z")(ann);
  written(ann.commands.putBack(saved));
  assert.equal(shown(ann), "[Garden] kitchen garden zulu");
});

test("beats Write puts at the end of the scene above, or in place of a scene's only beat, land in the scene they are shown in", t => {
  const edit = (session: Session, order: string, fields: { removeBeats?: string[]; removeHeadings?: string[] }) => {
    assert.equal(session.commands.writerEdit({
      order: order.split(" ").map(id => ({ kind: id.startsWith("H") ? "heading" : "beat", id })),
      create: [{ id: "N", narration: [{ text: "new", marks: {} }], visual: [], fields: {} }],
      splices: [], marks: [], removeBeats: [], removeHeadings: [], removeComments: [], paragraphs: [], stamped: [], ...fields
    }, { by: "Ann", at: "2026-12-29T00:00:00.000Z" }).kind, "written");
  };
  const replaced = people(t, 2001, 3001).ann;
  edit(replaced, "HA A HK N HG G Z", { removeBeats: ["K"] });
  assert.equal(shown(replaced), "[Intro] alpha [Kitchen] new [Garden] garden zulu");
  const joined = people(t, 2001, 3001).ann;
  edit(joined, "HA A HK N G Z", { removeBeats: ["K"], removeHeadings: ["HG"] });
  assert.equal(shown(joined), "[Intro] alpha [Kitchen] new garden zulu");
  const hidden = people(t, 2001, 3001).ann;
  removeKitchen(hidden);
  edit(hidden, "HA A N HG G Z", {});
  assert.equal(shown(hidden), "[Intro] alpha new [Garden] garden zulu");
  const last = people(t, 2001, 3001).ann;
  removeKitchen(last);
  removeGarden(last);
  edit(last, "HA A G Z N", {});
  assert.equal(shown(last), "[Intro] alpha garden zulu new");
});

test("one Write edit that removes two headers, each below a deleted scene, moves both deleted scenes out of the way", t => {
  const ids = ["a", "x", "b", "c", "y", "d", "e"];
  const session = open(documentToFormat4(migrateRows({
    schema: 5, title: "Script", docId: "two-emptied-scenes", rows: ids.map(id => ({ id, audioText: id })),
    sections: ids.map(id => ({ id: "H" + id, name: id.toUpperCase(), firstSceneId: id }))
  }), cells), 2001);
  t.after(() => { session.close(); });
  written(session.commands.removeRows(["x", "y"]));
  assert.equal(session.commands.writerEdit({
    order: ["Ha", "a", "b", "Hc", "c", "d", "He", "e"].map(id => ({ kind: id.startsWith("H") ? "heading" : "beat", id })),
    create: [], splices: [], marks: [], removeBeats: [], removeHeadings: ["Hb", "Hd"], removeComments: [], paragraphs: [], stamped: []
  }, { by: "Ann", at: "2026-12-29T00:00:00.000Z" }).kind, "written");
  assert.equal(shown(session), "[A] a b [C] c d [E] e");
  undo(session);
  undo(session);
  assert.equal(shown(session), "[A] a [X] x [B] b [C] c [Y] y [D] d [E] e");
});

interface Beat { id: string; state: "shown" | "archived" | "deleted" | "removed header" }
interface Scene { id: string; beats: Beat[] }
type Script = Scene[];
function place({ beats }: Scene, at: number, id: string) {
  // why: a new beat lands directly above the next shown one, so below archived beats that stand between
  while (at < beats.length && beats[at]?.state !== "shown") at++;
  beats.splice(at, 0, { id, state: "shown" });
}
const holds = (scene: Scene) =>scene.beats.some(beat => beat.state === "shown");
const outline = (script: Script) => script.filter(holds).map(scene => scene.id + ":" + scene.beats.filter(beat => beat.state === "shown").map(beat => beat.id).join(","));
function outlineOf(session: Session) {
  const document = session.document(), starts = new Map(scenesInOrder(document)?.map(scene => [scene.firstSceneId, scene.id])), out: string[] = [];
  for (const row of document.rows) {
    if (starts.has(row.id) || !out.length) out.push((starts.get(row.id) ?? "") + ":" + row.id);
    else out.push((out.pop() ?? "") + "," + row.id);
  }
  return out;
}
function randomSource(seed: number) {
  let value = seed * 2654435761 >>> 0 || 1;
  return (count: number) => {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    return (value >>> 0) % count;
  };
}
const RUNS = 60;

test("random deletes, archives, restores, put backs, header removals, adds, moves, undos and redos follow the plain rule", t => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const random = randomSource(seed), log: string[] = [];
    let session = open(START, 2001);
    let model: Script = [{ id: "", beats: [] }, ...[["HA", "A"], ["HK", "K"], ["HG", "G", "Z"]].map(([id = "", ...beats]) =>
      ({ id, beats: beats.map(beat => ({ id: beat, state: "shown" as const })) }))];
    let past: Script[] = [], future: Script[] = [];
    const saved = new Map(session.historyOutline().flatMap(entry => "beat" in entry ? [[entry.beat.id, entry.beat] as const] : []));
    const pick = <T>(items: readonly T[]) => items[random(items.length)];
    const beats = (state: Beat["state"]) => model.flatMap(scene => scene.beats.filter(beat => beat.state === state).map(beat => beat.id));
    const spot = (id: string) => {
      const scene = model.find(item => item.beats.some(beat => beat.id === id));
      assert.ok(scene);
      return { scene, at: scene.beats.findIndex(beat => beat.id === id) };
    };
    const step = (change: () => void) => { past.push(structuredClone(model)); future = []; change(); };
    const setState = (id: string, state: Beat["state"]) => { const { scene, at } = spot(id); scene.beats[at] = { id, state }; };
    for (let turn = 0; turn < 14; turn++) {
      const live = pick(beats("shown")), hidden = pick(beats("archived")), gone = pick(beats("deleted").filter(id => saved.has(id)));
      const header = pick(model.filter(scene => scene.id && holds(scene)));
      switch (random(11)) {
        case 9: {
          const target = pick(beats("shown").filter(id => id !== live));
          if (!live || !target) break;
          const from = spot(live), next = from.scene.beats.slice(from.at + 1).find(beat => beat.state === "shown");
          const result = session.commands.moveBlocks([{ kind: "beat", id: live }], { kind: "beat", id: target });
          log.push("move " + live + " above " + target + ": " + result.kind);
          assert.equal(result.kind, next?.id === target ? "unchanged" : "written", "seed " + seed + ": " + log.join(", "));
          if (result.kind === "written") step(() => {
            const { scene, at } = spot(live);
            scene.beats.splice(at, 1);
            const beside = spot(target);
            beside.scene.beats.splice(beside.at, 0, { id: live, state: "shown" });
          });
          break;
        }
        case 10: {
          const below = random(3) ? header : undefined;
          if (!live || header && !below && random(2)) break;
          const result = session.commands.moveBlocks([{ kind: "beat", id: live }], below ? { kind: "heading", id: below.id } : null);
          log.push("move " + live + " above " + (below?.id ?? "the end") + ": " + result.kind);
          if (result.kind === "written") step(() => {
            const above = model.slice(0, below ? model.indexOf(below) : undefined).findLast(holds) ?? model[0];
            const { scene, at } = spot(live);
            scene.beats.splice(at, 1);
            above?.beats.push({ id: live, state: "shown" });
          });
          break;
        }
        case 0: case 1: if (live) { log.push("delete " + live); removeBeat(live)(session); step(() => { setState(live, "deleted"); }); } break;
        case 2: if (live) { log.push("archive " + live); written(session.commands.setField({ kind: "editor-beat", id: live, field: "beatArchived" }, true)); step(() => { setState(live, "archived"); }); } break;
        case 3: if (hidden) { log.push("restore " + hidden); written(session.commands.clearField({ kind: "editor-beat", id: hidden, field: "beatArchived" })); step(() => { setState(hidden, "shown"); }); } break;
        case 4: if (header) {
          log.push("remove " + header.id);
          written(session.commands.removeHeading(header.id));
          step(() => {
            const at = model.indexOf(header), above = model.slice(0, at).findLast(holds) ?? model[0];
            above?.beats.push({ id: header.id, state: "removed header" }, ...header.beats);
            model.splice(at, 1);
          });
        } break;
        case 5: if (live) {
          const side = random(2) ? "below" : "above";
          const created = written(session.commands.insertAdjacentBeat(live, side, undefined, undefined, "more")).created;
          log.push("add " + created + " " + side + " " + live);
          step(() => { const { scene, at } = spot(live); if (side === "below") place(scene, at + 1, created); else scene.beats.splice(at, 0, { id: created, state: "shown" }); });
        } break;
        case 6: { const back = past.pop(); if (back) { log.push("undo"); undo(session); future.push(model); model = back; } break; }
        case 7: { const next = future.pop(); if (next) { log.push("redo"); written(session.commands.redo()); past.push(model); model = next; } break; }
        default: {
          const beat = gone && saved.get(gone);
          if (beat && random(2)) {
            const created = written(session.commands.putBack(beat)).created;
            log.push("put back " + gone + " as " + created);
            step(() => {
              const { left, right, scene } = beat.placement, near = beats("shown");
              const home = model.find(item => item.id === (scene ?? ""));
              const all = model.flatMap(item => item.beats), header = all.findIndex(entry => entry.id === scene);
              const above = all.slice(0, Math.max(0, header)).findLast(entry => entry.state === "shown"), first = near[0];
              const beside = (id: string | null) => id !== null && near.includes(id) && (scene === null || !home || spot(id).scene === home);
              if (left !== null && beside(left)) { const beside = spot(left); place(beside.scene, beside.at + 1, created); }
              else if (right !== null && beside(right)) { const beside = spot(right); place(beside.scene, beside.at, created); }
              else if (home) place(home, 0, created);
              else if (above) { const beside = spot(above.id); place(beside.scene, beside.at + 1, created); }
              else if (first) { const beside = spot(first); place(beside.scene, beside.at, created); }
              else if (model[0]) place(model[0], 0, created);
            });
          } else if (random(3) === 0) {
            log.push("reopen");
            const state = documentToFormat4(JSON.parse(JSON.stringify(session.document())) as Parameters<typeof documentToFormat4>[0], cells);
            session.close();
            session = open(state, 2002 + turn);
            past = [];
            future = [];
            model = model.map(scene => ({ ...scene, beats: scene.beats.filter(beat => beat.state === "shown" || beat.state === "archived") })).filter(scene => !scene.id || scene.beats.length);
          }
        }
      }
      assert.deepEqual(outlineOf(session), outline(model), "seed " + seed + ": " + log.join(", "));
    }
    session.close();
  }
  t.diagnostic(RUNS + " runs");
});

test("two people's random deletes, archives, restores, put backs, header removals, adds, moves and undos leave equal copies", t => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const random = randomSource(seed + 7000), swap = random(2);
    const { ann, ben } = people(t, swap ? 3001 : 2001, swap ? 2001 : 3001);
    const saved = ann.historyOutline().flatMap(entry => "beat" in entry ? [entry.beat] : []);
    for (let turn = 0; turn < 18; turn++) {
      const session = random(2) ? ann : ben, document = session.document(), rows = document.rows.map(row => row.id);
      const beat = rows[random(rows.length)], header = scenesInOrder(document)?.[random(3)]?.id, commands = session.commands;
      const archived = ["A", "K", "G", "Z"][random(4)] ?? "A", past = saved[random(saved.length)];
      const change = random(9);
      if (change <= 1 && beat) commands.removeRows([beat]);
      else if (change === 2 && beat) commands.setField({ kind: "editor-beat", id: beat, field: "beatArchived" }, true);
      else if (change === 3) commands.clearField({ kind: "editor-beat", id: archived, field: "beatArchived" });
      else if (change === 4 && header) commands.removeHeading(header);
      else if (change === 5 && beat) commands.insertAdjacentBeat(beat, random(2) ? "below" : "above", undefined, undefined, "more");
      else if (change === 6) commands.undo();
      else if (change === 7 && past && !rows.includes(past.id)) commands.putBack(past);
      else if (beat) moveSomewhere(random, session, beat);
      if (random(3) === 0) meet(ann, ben, !!random(2));
    }
    meet(ann, ben, !!random(2));
  }
  t.diagnostic(RUNS + " runs");
});

function moveSomewhere(random: (count: number) => number, session: Session, beat: string) {
  const document = session.document(), others = document.rows.filter(row => row.id !== beat), target = others[random(others.length)];
  const header = scenesInOrder(document)?.[random(4)]?.id, where = random(3);
  return session.commands.moveBlocks([{ kind: "beat", id: beat }], where === 0 && target ? { kind: "beat", id: target.id }
    : where === 1 && header ? { kind: "heading", id: header } : null).kind === "written";
}

test("a person's random moves, deletes and archives, undone after a co-writer's header removals, leave every beat in the scene it was in", t => {
  let returned = 0;
  for (let seed = 1; seed <= RUNS; seed++) {
    const random = randomSource(seed + 21000), swap = random(2), log: string[] = [];
    const { ann, ben } = people(t, swap ? 3001 : 2001, swap ? 2001 : 3001);
    for (const beat of ["K", "G"]) for (let more = random(3); more > 0; more--) written(ben.commands.insertAdjacentBeat(beat, "below", undefined, undefined, "more"));
    meet(ann, ben, true);
    const start = outlineOf(ann), home = new Map(start.flatMap(scene => {
      const [name = "", beats = ""] = scene.split(":");
      return beats.split(",").map(beat => [beat, name] as const);
    }));
    const removed: string[] = [];
    for (let turn = 0; turn < 10; turn++) {
      const rows = ann.document().rows.map(row => row.id), beat = rows[random(rows.length)] ?? "A", change = random(5);
      const header = scenesInOrder(ben.document())?.[1 + random(2)]?.id;
      if (change === 0 && rows.length > 1) removeBeat(beat)(ann);
      else if (change === 1 && rows.length > 1) written(ann.commands.setField({ kind: "editor-beat", id: beat, field: "beatArchived" }, true));
      else if (change === 2 && header) { written(ben.commands.removeHeading(header)); removed.push(header); log.push("remove " + header); }
      else moveSomewhere(random, ann, beat);
      if (change !== 2) log.push(change + " " + beat);
      if (random(4)) meet(ann, ben, !!random(2));
    }
    meet(ann, ben, !!random(2));
    while (ann.commands.undo().kind !== "unchanged");
    meet(ann, ben, !!random(2));
    const now = new Map(outlineOf(ann).flatMap(scene => {
      const [name = "", beats = ""] = scene.split(":");
      return beats.split(",").map(beat => [beat, name] as const);
    }));
    const why = "seed " + seed + ": " + log.join(", ") + " | " + start.join(" ") + " -> " + outlineOf(ann).join(" ");
    assert.deepEqual([...now.keys()].sort(), [...home.keys()].sort(), why);
    for (const [beat, scene] of home) if (!removed.includes(scene)) { assert.equal(now.get(beat), scene, beat + ", " + why); returned++; }
    for (let left = removed.length; left > 0; left--) undo(ben);
    meet(ann, ben, !!random(2));
    assert.deepEqual(outlineOf(ann), start, why);
  }
  t.diagnostic(RUNS + " runs, " + returned + " beats");
});

test("two people's random moves, adds, archives, restores and undone moves lose no beat, and every scene with a beat in it keeps its name", t => {
  for (let seed = 1; seed <= RUNS; seed++) {
    const random = randomSource(seed + 14000), swap = random(2);
    const { ann, ben } = people(t, swap ? 3001 : 2001, swap ? 2001 : 3001);
    const made = new Set(["A", "K", "G", "Z"]), log: string[] = [];
    for (let turn = 0; turn < 18; turn++) {
      const session = random(2) ? ann : ben, { commands } = session, change = random(7);
      const beat = session.document().rows[random(session.document().rows.length)]?.id;
      const archived = [...made][random(made.size)] ?? "A";
      if (change === 0 && beat) made.add(written(commands.insertAdjacentBeat(beat, random(2) ? "below" : "above", undefined, undefined, "more")).created);
      else if (change === 1 && beat) commands.setField({ kind: "editor-beat", id: beat, field: "beatArchived" }, true);
      else if (change === 2) commands.clearField({ kind: "editor-beat", id: archived, field: "beatArchived" });
      else if (beat && moveSomewhere(random, session, beat) && change === 3) {
        undo(session);
        if (random(2)) written(commands.redo());
      }
      log.push(change + " " + beat);
      if (random(3) === 0) meet(ann, ben, !!random(2));
    }
    meet(ann, ben, !!random(2));
    for (const id of made) ann.commands.clearField({ kind: "editor-beat", id, field: "beatArchived" });
    const names = ann.historyOutline().flatMap(entry => "heading" in entry ? [entry.heading] : []);
    assert.deepEqual(ann.document().rows.map(row => row.id).sort(), [...made].sort(), "seed " + seed + ": " + log.join(", "));
    assert.deepEqual(names.sort(), ["Garden", "Intro", "Kitchen"], "seed " + seed + ": " + log.join(", "));
  }
  t.diagnostic(RUNS + " runs");
});
