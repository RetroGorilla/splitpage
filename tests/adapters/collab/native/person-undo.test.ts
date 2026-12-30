import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { prng } from "../../../../src/test/_paste-gen.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { NativeRegistryChange } from "../../../../src/adapters/collab/native/registry-commands.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { anchor, open, receive, seed, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const FIELDS = {
  rows: [{ id: "A", audioText: "alpha" }, { id: "B", audioText: "beta" }],
  people: [{ id: "p1", name: "Jo" }],
  productionTags: [{ id: "t_rope", cat: "prop", name: "Rope", owner: "p1" }, { id: "t_lamp", cat: "prop", name: "Lamp" }],
  brollShots: [{ id: "bs1", name: "pier", origin: "list" }]
};
const STORAGE: Record<string, (fields?: object) => Uint8Array> = {
  "Format 4": fields => documentToFormat4(migrateRows({ schema: 2, title: "Owners", docId: "person-undo", ...FIELDS, ...fields }), cells),
  "older storage": fields => seed({ ...FIELDS, ...fields })
};
const WAGON = { rows: [{ id: "A", audioText: '<span class="tag-anchor" data-tag-cat="prop" data-tag-name="Wagon">Wagon</span>' }] };
function withoutWagonEntry(state: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    const tags = doc.getMap<Y.Map<unknown>>("tags"), before = tags.size;
    for (const id of [...tags.keys()]) if (id !== "t_rope" && id !== "t_lamp") tags.delete(id);
    assert.equal(tags.size, before - 1);
    return Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
}
const IDS = [[2001, 3001], [3001, 2001]] as const;
const RUNS = 40;

function people(t: TestContext, state: Uint8Array, annId = 2001, benId = 3001) {
  const ann = open(state, annId), ben = open(state, benId);
  t.after(() => { ann.close(); ben.close(); });
  return { ann, ben };
}
function send(from: Session, to: Session) {
  let sent = 0;
  const stop = to.subscribeLocalUpdates(() => { sent++; });
  receive(to, from.encodeState());
  to.document();
  stop();
  assert.equal(sent, 0, "taking in a co-writer's change writes nothing back");
}
function meet(ann: Session, ben: Session, annFirst = true) {
  const [first, second] = annFirst ? [ann, ben] : [ben, ann];
  send(first, second);
  send(second, first);
  send(first, second);
  assert.deepEqual(ann.document(), ben.document());
  const fresh = open(ann.encodeState(), 9001);
  try { assert.deepEqual(fresh.document(), ann.document()); } finally { fresh.close(); }
}
function change(session: Session, request: NativeRegistryChange) {
  written(session.commands.changeRegistry(request));
  session.stopCapturing();
}
function assign(session: Session, collection: "tags" | "shots", id: string, owner: { fields: { owner?: string }; ownerName?: string }) {
  if (collection === "shots") return change(session, { kind: "set", collection, ids: [id], ...owner });
  const tag = session.document().productionTags.find(item => item?.id === id);
  assert.ok(tag);
  change(session, { kind: "updateTags", tags: [{ cat: tag.cat, name: tag.name }], ...owner });
}
const own = (session: Session, collection: "tags" | "shots", id: string, owner: string) => assign(session, collection, id, { fields: { owner } });
const newOwner = (session: Session, collection: "tags" | "shots" = "tags", id = "t_rope") => {
  assign(session, collection, id, { fields: {}, ownerName: "Cy" });
  const person = session.document().people.find(({ name }) => name === "Cy");
  assert.ok(person);
  return person.id;
};
const newestOwner = (session: Session, collection: "tags" | "shots", id: string) =>
  (collection === "tags" ? session.document().productionTags : session.document().brollShots).find(record => record?.id === id)?.owner;
const names = (session: Session) => session.document().people.map(({ name }) => name);
function owners(session: Session) {
  const { people: listed, productionTags, brollShots } = session.document();
  const nameOf = (id: string | undefined) => listed.find(person => person.id === id)?.name ?? "";
  return Object.fromEntries([...productionTags.map(tag => [tag?.name, nameOf(tag?.owner)]), ...brollShots.map(shot => [shot.name, nameOf(shot.owner)])]) as Record<string, string>;
}

for (const [storage, state] of Object.entries(STORAGE)) {
  test(`${storage}: undoing a new owner clears only the owner that person set while a co-writer gave them other work, and Redo sets it again`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      const cy = newOwner(ann);
      meet(ann, ben, annFirst);
      own(ben, "tags", "t_lamp", cy);
      own(ben, "shots", "bs1", cy);
      meet(ann, ben, annFirst);
      written(ann.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Jo", Lamp: "Cy", pier: "Cy" }]);
      written(ann.commands.redo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Cy", Lamp: "Cy", pier: "Cy" }]);
      written(ann.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Jo", Lamp: "Cy", pier: "Cy" }]);
      written(ben.commands.undo());
      written(ben.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Jo", Lamp: "", pier: "" }]);
    }
  });

  for (const [what, use] of [["an item", ["tags", "t_lamp"]], ["a shot", ["shots", "bs1"]]] as const) {
    test(`${storage}: ${what} alone keeps the person, also when the new owner was set on a shot`, t => {
      const { ann, ben } = people(t, state());
      const cy = newOwner(ann, use[0] === "tags" ? "shots" : "tags", use[0] === "tags" ? "bs1" : "t_rope");
      meet(ann, ben);
      own(ben, use[0], use[1], cy);
      meet(ann, ben);
      written(ann.commands.undo());
      meet(ann, ben);
      assert.deepEqual(names(ann), ["Jo", "Cy"]);
      assert.equal(owners(ann)[use[0] === "tags" ? "Lamp" : "pier"], "Cy");
      assert.equal(owners(ann)[use[0] === "tags" ? "pier" : "Rope"], use[0] === "tags" ? "" : "Jo");
    });
  }

  test(`${storage}: with nobody else using them the person goes, and Redo brings person and owner back`, t => {
    for (const [what, use] of [
      ["never used", () => undefined],
      ["taken back", (ben: Session, cy: string) => { own(ben, "tags", "t_lamp", cy); written(ben.commands.undo()); }],
      ["on a deleted item", (ben: Session, cy: string) => {
        own(ben, "tags", "t_lamp", cy);
        change(ben, { kind: "remove", collection: "tags", ids: ["t_lamp"] });
      }]
    ] as const) {
      const { ann, ben } = people(t, state());
      const cy = newOwner(ann);
      meet(ann, ben);
      use(ben, cy);
      meet(ann, ben);
      written(ann.commands.undo());
      meet(ann, ben);
      assert.deepEqual([names(ann), owners(ann).Rope], [["Jo"], "Jo"], what);
      written(ann.commands.redo());
      meet(ann, ben);
      assert.deepEqual([names(ann), owners(ann).Rope], [["Jo", "Cy"], "Cy"], what);
    }
  });

  test(`${storage}: a new owner undone after later owner changes on the same item is judged on what is left`, t => {
    const { ann, ben } = people(t, state());
    newOwner(ann);
    own(ann, "tags", "t_rope", "p1");
    written(ann.commands.undo());
    assert.equal(owners(ann).Rope, "Cy");
    written(ann.commands.undo());
    meet(ann, ben);
    assert.deepEqual([names(ann), owners(ann).Rope], [["Jo"], "Jo"]);
  });

  test(`${storage}: one new owner for several items goes with all of them, and a person brought back by Redo is kept once used`, t => {
    const { ann, ben } = people(t, state());
    change(ann, { kind: "updateTags", tags: [{ cat: "prop", name: "Rope" }, { cat: "prop", name: "Lamp" }], fields: {}, ownerName: "Cy" });
    written(ann.commands.undo());
    assert.deepEqual([names(ann), owners(ann)], [["Jo"], { Rope: "Jo", Lamp: "", pier: "" }]);
    written(ann.commands.redo());
    meet(ann, ben);
    const cy = ben.document().people.find(({ name }) => name === "Cy")?.id;
    assert.ok(cy);
    own(ben, "shots", "bs1", cy);
    meet(ann, ben);
    written(ann.commands.undo());
    meet(ann, ben);
    assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Jo", Lamp: "", pier: "Cy" }]);
  });

  for (const [what, given] of Object.entries({
    "an existing item": ["Rope"], "a tagged word with no stored entry": ["Wagon"], "several items at once": ["Rope", "Wagon"], "a shot": ["pier"]
  })) test(`${storage}: a new owner given to ${what} is undone, set again and undone while a co-writer's item keeps the person`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, withoutWagonEntry(state(WAGON)), annId, benId);
      const wagon = ann.document().productionTags.find(tag => tag?.name === "Wagon")?.id;
      assert.ok(wagon && !ann.ydoc.getMap("tags").has(wagon), "the word has no stored entry yet");
      change(ann, what === "a shot" ? { kind: "set", collection: "shots", ids: ["bs1"], fields: {}, ownerName: "Cy" }
        : { kind: "updateTags", tags: given.map(name => ({ cat: "prop", name })), fields: {}, ownerName: "Cy" });
      meet(ann, ben, annFirst);
      const cy = ben.document().people.find(({ name }) => name === "Cy")?.id;
      assert.ok(cy);
      own(ben, "tags", "t_lamp", cy);
      meet(ann, ben, annFirst);
      const undone = { Rope: "Jo", Lamp: "Cy", Wagon: "", pier: "" }, set = { ...undone, ...Object.fromEntries(given.map(name => [name, "Cy"])) };
      assert.deepEqual(owners(ann), set);
      for (const action of ["undo", "redo", "undo"] as const) {
        written(ann.commands[action]());
        meet(ann, ben, annFirst);
        assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], action === "undo" ? undone : set], action);
      }
    }
  });

  for (const arrived of [true, false]) test(`${storage}: undoing an item's new owner leaves the owner a co-writer gave it ${arrived ? "before" : "at the same moment as"} the Undo`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Net" }, ownerName: "Cy" });
      meet(ann, ben, annFirst);
      const net = ben.document().productionTags.find(tag => tag?.name === "Net")?.id, cy = ben.document().people.find(({ name }) => name === "Cy")?.id;
      assert.ok(net && cy);
      own(ben, "tags", net, "p1");
      if (arrived) {
        meet(ann, ben, annFirst);
        own(ann, "tags", net, cy);
        written(ann.commands.undo());
      }
      written(ann.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann).Net], [["Jo"], "Jo"]);
    }
  });

  test(`${storage}: Redo brings an item's new owner back after a co-writer gave the item to someone else and undid that`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Net" }, ownerName: "Cy" });
      written(ann.commands.undo());
      meet(ann, ben, annFirst);
      const net = ben.document().productionTags.find(tag => tag?.name === "Net")?.id;
      assert.ok(net);
      own(ben, "tags", net, "p1");
      written(ben.commands.undo());
      meet(ann, ben, annFirst);
      written(ann.commands.redo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann).Net], [["Jo", "Cy"], "Cy"]);
    }
  });

  test(`${storage}: an owner a co-writer cleared and brought back with Undo is still the new owner's own work`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) for (const [collection, id, name] of [["tags", "t_rope", "Rope"], ["shots", "bs1", "pier"]] as const) {
      const { ann, ben } = people(t, state(), annId, benId);
      written(ann.commands.typeText(anchor(ann, 5), "s", {}));
      ann.stopCapturing();
      const cy = newOwner(ann, collection, id);
      meet(ann, ben, annFirst);
      own(ben, collection, id, "");
      written(ben.commands.undo());
      meet(ann, ben, annFirst);
      assert.equal(owners(ann)[name], "Cy");
      ann.commands.undo();
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)[name], ann.document().rows[0]?.audioText], [["Jo"], "", "alphas"]);
      written(ann.commands.redo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)[name]], [["Jo", "Cy"], "Cy"]);
      assert.equal(newestOwner(ann, collection, id), cy);
    }
  });

  test(`${storage}: Undo stops at a person added in People whom a co-writer has given work, and leaves older edits alone`, t => {
    for (const [annId, benId] of IDS) {
      const { ann, ben } = people(t, state(), annId, benId);
      written(ann.commands.typeText(anchor(ann, 5), "s", {}));
      ann.stopCapturing();
      change(ann, { kind: "create", collection: "people", fields: { name: "Cy" } });
      meet(ann, ben);
      const cy = ben.document().people.find(({ name }) => name === "Cy")?.id;
      assert.ok(cy);
      own(ben, "tags", "t_lamp", cy);
      meet(ann, ben);
      const before = ann.document();
      assert.deepEqual(ann.commands.undo(), { kind: "unchanged", spent: true });
      meet(ann, ben);
      assert.deepEqual(ann.document(), before);
      written(ann.commands.undo());
      meet(ann, ben);
      assert.deepEqual([ann.document().rows[0]?.audioText, names(ann), owners(ann).Lamp], ["alpha", ["Jo", "Cy"], "Cy"]);
    }
  });

  test(`${storage}: an Undo that stops at a person a co-writer uses makes no Redo step, so Redo brings back the writer's own earlier assignment`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state(), annId, benId);
      change(ann, { kind: "create", collection: "people", fields: { name: "Cy" } });
      const cy = ann.document().people.find(({ name }) => name === "Cy")?.id;
      assert.ok(cy);
      own(ann, "tags", "t_rope", cy);
      meet(ann, ben, annFirst);
      own(ben, "tags", "t_lamp", cy);
      meet(ann, ben, annFirst);
      const assigned = ann.document();
      written(ann.commands.undo());
      const undone = ann.document();
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Jo", Lamp: "Cy", pier: "" }]);
      assert.deepEqual(ann.commands.undo(), { kind: "unchanged", spent: true });
      assert.deepEqual(ann.document(), undone);
      assert.equal(written(ann.commands.redo()).spent, undefined);
      meet(ann, ben, annFirst);
      assert.deepEqual(ann.document(), assigned);
      assert.deepEqual(ann.commands.redo(), { kind: "unchanged" });
    }
  });

  for (const from of ["a new owner", "People"]) test(`${storage}: alone, undoing everything after adding an item owned by a person from ${from} takes the person, and an owner from before stays`, t => {
    const { ann } = people(t, state());
    change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Mast", owner: "p1" } });
    if (from === "People") change(ann, { kind: "create", collection: "people", fields: { name: "Cy" } });
    else newOwner(ann);
    const cy = ann.document().people.find(({ name }) => name === "Cy")?.id;
    assert.ok(cy);
    change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Net", owner: cy } });
    for (let press = 0; press < 4; press++) ann.commands.undo();
    assert.deepEqual([names(ann), owners(ann)], [["Jo"], { Rope: "Jo", Lamp: "", Mast: "Jo", Net: "", pier: "" }]);
  });

  test(`${storage}: in random turns, also changing the other's owner and undoing that, a new owner goes unless a co-writer gave them work`, t => {
    for (let run = 1; run <= RUNS; run++) {
      const rand = prng(run), pick = (count: number) => Math.floor(rand() * count), trail: string[] = [];
      const [annId, benId] = IDS[run % 2] ?? IDS[0];
      const { ann, ben } = people(t, state(), annId, benId);
      const cy = newOwner(ann), sync = () => { if (pick(3)) meet(ann, ben, !!pick(2)); };
      const rope = (session: Session) => session.document().productionTags.find(tag => tag?.id === "t_rope")?.owner;
      meet(ann, ben);
      for (let turn = 0; turn < 8; turn++) {
        const owner = ["", "p1", cy][pick(3)] ?? "", action = pick(4);
        trail.push(action + ":" + owner);
        if (action === 0) {
          if ((ben.document().productionTags.find(tag => tag?.id === "t_lamp")?.owner ?? "") !== owner) own(ben, "tags", "t_lamp", owner);
        } else if (action === 3) {
          change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Net " + turn } });
          const net = ann.document().productionTags.find(tag => tag?.name === "Net " + turn)?.id;
          assert.ok(net);
          if (owner) own(ann, "tags", net, owner);
        } else {
          const who = action === 1 ? ben : ann;
          if (rope(who) === "p1") continue;
          own(who, "tags", "t_rope", "p1");
          if (who === ben) sync();
          who.commands.undo();
        }
        sync();
      }
      meet(ann, ben);
      const used = owners(ann).Lamp === "Cy";
      for (let press = 0; press < 12; press++) ann.commands.undo();
      meet(ann, ben);
      assert.deepEqual([names(ann), owners(ann).Lamp === "Cy"], [used ? ["Jo", "Cy"] : ["Jo"], used], run + ": " + trail.join(", "));
      ann.close();
      ben.close();
    }
  });

  test(`${storage}: an owner still on its way when the new owner is undone reads as nobody until Redo, and the copies agree`, t => {
    for (const annFirst of [true, false]) {
      const { ann, ben } = people(t, state());
      const cy = newOwner(ann);
      meet(ann, ben);
      own(ben, "tags", "t_lamp", cy);
      written(ann.commands.undo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo"], { Rope: "Jo", Lamp: "", pier: "" }]);
      written(ann.commands.redo());
      meet(ann, ben, annFirst);
      assert.deepEqual([names(ann), owners(ann)], [["Jo", "Cy"], { Rope: "Cy", Lamp: "Cy", pier: "" }]);
    }
  });
}
