import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { open, receive, written } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const START = {
  rows: ["A", "B", "C", "D"].map(id => ({ id, audioText: id, ...(id === "A" && { lengthSeconds: 10, status: "todo" }) })),
  people: ["p0", "p1", "p2"].map(id => ({ id, name: id })), productionTags: [{ id: "t1", cat: "prop", name: "Lamp", notes: "old", owner: "p0", path: "C:/old" }],
  brollShots: [{ id: "s1", name: "crane", notes: "old", owner: "p0", location: "Pier" }, { id: "s2", name: "pier" }]
};
const STATE = documentToFormat4(migrateRows({ schema: 2, title: "Same", docId: "same-undo", ...START }), cells);
const ORDERS = [[2001, 3001], [3001, 2001]] as const;

interface Kind {
  readonly change: (s: Session, value: unknown) => { readonly kind: string };
  readonly read: (s: Session) => unknown;
  readonly same: unknown;
  readonly other: unknown;
}
const beatField = (field: "status" | "lengthSeconds", same: unknown, other: unknown): Kind => ({
  change: (s, value) => value === null ? s.commands.clearField({ kind: "beat", id: "A", field }) : s.commands.setField({ kind: "beat", id: "A", field }, value),
  read: s => s.document().rows[0]?.[field] ?? null, same, other
});
const record = (collection: "tags" | "shots", at: number, field: string, same: string, other: string): Kind => {
  const found = (s: Session) => { const { productionTags, brollShots } = s.document(); return (collection === "tags" ? productionTags : brollShots)[at]; };
  return {
    change: (s, value) => s.commands.changeRegistry({ kind: "set", collection, ids: [found(s)?.id ?? ""], fields: { [field]: value } }),
    read: s => (found(s) as Record<string, unknown> | undefined)?.[field] || "", same, other
  };
};
const VALUES: Record<string, Kind> = {
  status: beatField("status", "ready", "shot"), length: beatField("lengthSeconds", 7, 8), "cleared length": beatField("lengthSeconds", null, 8),
  "item note": record("tags", 0, "notes", "new", "newer"), "item owner": record("tags", 0, "owner", "p1", "p2"), "cleared file path": record("tags", 0, "path", "", "D:/new"),
  "shot note": record("shots", 0, "notes", "new", "newer"), "shot owner": record("shots", 0, "owner", "p1", "p2"),
  "shot location": record("shots", 0, "location", "Dock", "Quay"), "first shot location": record("shots", 1, "location", "Dock", "Quay")
};

function pair([annId, benId]: readonly [number, number]) {
  const ann = open(STATE, annId), ben = open(STATE, benId);
  return {
    ann, ben,
    meet() {
      receive(ann, ben.encodeState());
      receive(ben, ann.encodeState());
      assert.deepEqual(ann.document(), ben.document());
    },
    close() { ann.close(); ben.close(); }
  };
}
function make(s: Session, kind: Kind, value: unknown): void {
  assert.equal(kind.change(s, value).kind, "written");
  s.stopCapturing();
}

for (const [name, kind] of Object.entries(VALUES)) {
  test(`the same ${name} set at the same time is one change that either person can undo`, () => {
    for (const ids of ORDERS) for (const annFirst of [true, false]) {
      const { ann, ben, meet, close } = pair(ids), start = kind.read(ann), [first, second] = annFirst ? [ann, ben] : [ben, ann];
      make(ann, kind, kind.same);
      make(ben, kind, kind.same);
      meet();
      written(first.commands.undo());
      meet();
      assert.equal(kind.read(ann), start);
      const left = JSON.stringify(ann.document());
      second.commands.undo();
      meet();
      assert.equal(JSON.stringify(ann.document()), left);
      written(first.commands.redo());
      meet();
      assert.equal(kind.read(ann), kind.same);
      close();
    }
  });
}

for (const [name, kind] of Object.entries(VALUES).filter(([, { same }]) => same)) {
  test(`the same ${name} set at the same time, changed again and undone twice, returns to the start`, () => {
    for (const ids of ORDERS) {
      const { ann, ben, meet, close } = pair(ids), start = kind.read(ann);
      make(ann, kind, kind.same);
      make(ben, kind, kind.same);
      meet();
      make(ann, kind, kind.other);
      meet();
      for (const expected of name.startsWith("first ") ? [kind.same] : [kind.same, start]) {
        written(ann.commands.undo());
        meet();
        assert.equal(kind.read(ben), expected);
      }
      close();
    }
  });

  test(`a ${name} the other person set after seeing one's own, or a different one, is theirs and stays`, () => {
    for (const ids of ORDERS) for (const theirs of [kind.same, kind.other]) {
      const { ann, ben, meet, close } = pair(ids);
      make(ben, kind, kind.same);
      meet();
      make(ann, kind, kind.other);
      if (theirs === kind.same) make(ann, kind, kind.same);
      meet();
      assert.equal(ben.commands.undo().kind, "unchanged");
      meet();
      assert.equal(kind.read(ben), theirs);
      close();
    }
    for (const ids of ORDERS) {
      const { ann, ben, meet, close } = pair(ids);
      make(ann, kind, kind.other);
      make(ben, kind, kind.same);
      meet();
      const shown = kind.read(ben), loser = shown === kind.other ? ben : ann;
      loser.commands.undo();
      meet();
      assert.equal(kind.read(ben), shown);
      close();
    }
  });
}

test("the same note set with a new owner by one person and alone by the other: undoing it alone takes the note and leaves the owner", () => {
  for (const ids of ORDERS) {
    const { ann, ben, meet, close } = pair(ids), shot = () => ann.document().brollShots[0];
    written(ann.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["s1"], fields: { notes: "Dawn" }, ownerName: "Cy" }));
    ann.stopCapturing();
    const owner = shot()?.owner;
    written(ben.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["s1"], fields: { notes: "Dawn" } }));
    ben.stopCapturing();
    meet();
    written(ben.commands.undo());
    meet();
    assert.deepEqual([shot()?.notes, shot()?.owner], ["old", owner]);
    assert.equal(ann.document().people.find(({ id }) => id === owner)?.name, "Cy");
    close();
  }
});

test("the same length the other person cleared and set again after seeing one's own stays", () => {
  for (const ids of ORDERS) {
    const { ann, ben, meet, close } = pair(ids), length = beatField("lengthSeconds", 7, 8);
    make(ben, length, 7);
    meet();
    make(ann, length, null);
    make(ann, length, 7);
    meet();
    assert.equal(ben.commands.undo().kind, "unchanged");
    meet();
    assert.equal(length.read(ann), 7);
    close();
  }
});

for (const [name, change] of Object.entries({
  join: (s: Session) => s.commands.joinRow("B", "A", " "),
  "beat removal": (s: Session) => s.commands.removeRows(["C"])
})) {
  test(`the same ${name} at the same time comes back after both have pressed Undo`, () => {
    for (const ids of ORDERS) for (const annFirst of [true, false]) {
      const { ann, ben, meet, close } = pair(ids), rows = () => ann.document().rows.map(({ id }) => id).join("");
      for (const who of [ann, ben]) {
        written(change(who));
        who.stopCapturing();
      }
      meet();
      assert.notEqual(rows(), "ABCD");
      for (const who of annFirst ? [ann, ben] : [ben, ann]) {
        who.commands.undo();
        meet();
      }
      assert.equal(rows(), "ABCD");
      close();
    }
  });
}
