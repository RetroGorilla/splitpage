import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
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
const STORAGE: Record<string, () => Uint8Array> = {
  "Format 4": () => documentToFormat4(migrateRows({ schema: 2, title: "Owners", docId: "person-undo", ...FIELDS }), cells),
  "older storage": () => seed(FIELDS)
};
const IDS = [[2001, 3001], [3001, 2001]] as const;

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
const own = (session: Session, collection: "tags" | "shots", id: string, owner: string) =>
  change(session, { kind: "set", collection, ids: [id], fields: { owner } });
const newOwner = (session: Session, collection: "tags" | "shots" = "tags", id = "t_rope") => {
  change(session, { kind: "set", collection, ids: [id], fields: {}, ownerName: "Cy" });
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

  test(`${storage}: undoing an item added with a new owner keeps the item, clears its owner and keeps the person only for others`, t => {
    for (const used of [false, true]) {
      const { ann, ben } = people(t, state());
      change(ann, { kind: "create", collection: "tags", fields: { cat: "prop", name: "Net" }, ownerName: "Cy" });
      meet(ann, ben);
      const cy = ben.document().people.find(({ name }) => name === "Cy")?.id;
      assert.ok(cy);
      if (used) own(ben, "tags", "t_lamp", cy);
      meet(ann, ben);
      written(ann.commands.undo());
      meet(ann, ben);
      assert.deepEqual([names(ann), owners(ann)], [used ? ["Jo", "Cy"] : ["Jo"], { Rope: "Jo", Lamp: used ? "Cy" : "", Net: "", pier: "" }]);
      written(ann.commands.redo());
      meet(ann, ben);
      assert.equal(owners(ann).Net, "Cy");
    }
  });

  test(`${storage}: an owner a co-writer cleared and brought back with Undo is still the new owner's own work`, t => {
    for (const [annId, benId] of IDS) for (const annFirst of [true, false]) for (const [collection, id, name, before] of [["tags", "t_rope", "Rope", "Jo"], ["shots", "bs1", "pier", ""]] as const) {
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
      assert.deepEqual([names(ann), owners(ann)[name], ann.document().rows[0]?.audioText], [["Jo"], "", "alphas"], before);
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
