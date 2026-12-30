import assert from "node:assert/strict";
import { after, test } from "node:test";
import { dom } from "../../../../src/test/_dom.mjs";
import { documentToFormat4 } from "../../../../src/adapters/collab/format4/convert.ts";
import type { NativePackagingChange } from "../../../../src/adapters/collab/native/packaging.ts";
import { rowSlots } from "../../../../src/core/document/gallery.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { cells } from "./helpers.ts";
import { AT, commentInput, replyInput } from "./record-harness.ts";
import { anchor, open, receive } from "./restore-harness.ts";
import type { RestoreTestSession as Session } from "./restore-harness.ts";

after(() => { dom.window.close(); });

const picture = (letter: string) => ({ sha256: letter.repeat(64), mime: "image/png", width: 4, height: 4 });
const STATE = documentToFormat4(migrateRows({
  schema: 2, title: "Records", docId: "edited-records", rows: [{ id: "A", audioText: "alpha" }], people: [{ id: "p1", name: "Jo" }], productionTags: [], brollShots: [{ id: "s1", name: "crane", owner: "p1" }],
  packaging: { thumbnails: [{ id: "k1", imageRef: picture("a"), name: "one", note: "", layers: {} }], titles: [{ id: "t1", text: "First" }], pairs: [] }
}), cells);
const ORDERS = [[2001, 3001], [3001, 2001]] as const;

type Act = (s: Session) => { readonly kind: string };
const pack = (s: Session, change: NativePackagingChange) => s.commands.changePackaging(change);
const packaging = (s: Session) => s.document().packaging ?? { thumbnails: [], titles: [], pairs: [] };
const lastId = (list: readonly { readonly id: string }[]) => list.at(-1)?.id ?? "";
const gallery = (letter: string, imageName: string): Act => s => s.commands.setField({ kind: "gallery", id: "A" }, { imageRef: picture(letter), imageName });
const commentId = (s: Session) => lastId(s.document().comments);

interface Kind { readonly create: Act; readonly read: (s: Session) => unknown; readonly edits: Readonly<Record<string, Act>> }
const KINDS: Readonly<Record<string, Kind>> = {
  person: {
    create: s => s.commands.changeRegistry({ kind: "create", collection: "people", fields: { name: "Cy" } }),
    read: s => s.document().people,
    edits: { renamed: s => s.commands.changeRegistry({ kind: "set", collection: "people", ids: [lastId(s.document().people)], fields: { name: "Cyd" } }) }
  },
  title: {
    create: s => pack(s, { kind: "addTitle", text: "Second" }),
    read: packaging,
    edits: {
      edited: s => pack(s, { kind: "editTitle", id: lastId(packaging(s).titles), text: "Better" }),
      paired: s => pack(s, { kind: "addPair", thumb: "k1", title: lastId(packaging(s).titles) })
    }
  },
  thumbnail: {
    create: s => pack(s, { kind: "addThumbnail", imageRef: picture("b"), name: "two" }),
    read: packaging,
    edits: {
      noted: s => pack(s, { kind: "thumbnailNote", id: lastId(packaging(s).thumbnails), note: "mine" }),
      paired: s => pack(s, { kind: "addPair", thumb: lastId(packaging(s).thumbnails), title: "t1" })
    }
  },
  pair: {
    create: s => pack(s, { kind: "addPair", thumb: "k1", title: "t1" }),
    read: packaging,
    edits: { "marked ready": s => pack(s, { kind: "pairReady", id: lastId(packaging(s).pairs), on: true }) }
  },
  comment: {
    create: s => s.commands.createComment({ ...commentInput("c1"), quotedText: "lph", range: anchor(s, 1, 4) }),
    read: s => [s.document().comments, s.readRow("A")?.narration],
    edits: {
      "replied to": s => s.commands.createReply(commentId(s), { ...replyInput("r1", "keep me"), author: "Ann" }),
      resolved: s => s.commands.resolveComment({ comment: commentId(s) }, { by: "Ann", at: AT }),
      assigned: s => s.commands.setCommentAssignee(commentId(s), "Ann")
    }
  },
  picture: {
    create: gallery("c", "cup"),
    read: s => s.document().rows[0],
    edits: { renamed: gallery("c", "mug") }
  }
};

function pair([annId, benId]: readonly [number, number]) {
  const ann = open(STATE, annId), ben = open(STATE, benId);
  return {
    ann, ben,
    meet(annFirst = true) {
      const [first, second] = annFirst ? [ann, ben] : [ben, ann];
      receive(second, first.encodeState());
      receive(first, second.encodeState());
      assert.deepEqual(ann.document(), ben.document());
    },
    close() { ann.close(); ben.close(); }
  };
}
function act(s: Session, change: Act): void {
  assert.equal(change(s).kind, "written");
  s.stopCapturing();
}
const typed: Act = s => s.commands.typeText(anchor(s, 5), "§", {});
const copy = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

for (const [name, { create, read, edits }] of Object.entries(KINDS)) {
  for (const [edited, edit] of Object.entries(edits)) {
    test(`undoing a new ${name} that a co-writer has ${edited} leaves it with their change, and older edits alone`, () => {
      for (const ids of ORDERS) for (const annFirst of [true, false]) {
        const { ann, ben, meet, close } = pair(ids);
        act(ben, typed);
        act(ben, create);
        meet(annFirst);
        act(ann, edit);
        meet(annFirst);
        const before = copy([ben.document(), read(ben)]);
        assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true });
        meet(annFirst);
        assert.deepEqual(copy([ben.document(), read(ben)]), before);
        assert.equal(ben.commands.redo().kind, "unchanged");
        assert.equal(ben.commands.undo().kind, "written");
        meet(annFirst);
        assert.equal(ann.document().rows[0]?.audioText?.includes("§"), false, "the older edit is a press of its own");
        close();
      }
    });

    test(`undoing a new ${name} takes it away once the co-writer has undone that it was ${edited}, and Redo brings it back`, () => {
      for (const ids of ORDERS) {
        const { ann, ben, meet, close } = pair(ids), start = copy(read(ben));
        act(ben, create);
        meet();
        const created = copy(read(ben));
        act(ann, edit);
        meet();
        assert.equal(ann.commands.undo().kind, "written");
        meet();
        assert.equal(ben.commands.undo().kind, "written");
        meet();
        assert.deepEqual(copy(read(ann)), start);
        assert.equal(ben.commands.redo().kind, "written");
        meet();
        assert.deepEqual(copy(read(ann)), created);
        act(ann, edit);
        meet();
        assert.deepEqual(ben.commands.undo(), { kind: "unchanged", spent: true }, "one brought back by Redo stays in the same way");
        close();
      }
    });

    test(`working alone, a new ${name} that was ${edited} is undone and redone step by step`, () => {
      const s = open(STATE, 2001), views = [copy(read(s))];
      for (const change of [create, edit]) {
        act(s, change);
        views.push(copy(read(s)));
      }
      for (const [direction, at] of [["undo", 1], ["undo", 0], ["redo", 1], ["redo", 2], ["undo", 1], ["undo", 0]] as const) {
        assert.equal(s.commands[direction]().kind, "written");
        assert.deepEqual(copy(read(s)), views[at]);
      }
      s.close();
    });
  }
}

test("the rest of a step is still undone when a co-writer renamed the owner it created", () => {
  for (const ids of ORDERS) {
    const { ann, ben, meet, close } = pair(ids), names = () => ann.document().people.map(person => person.name), owner = () => ann.document().brollShots[0]?.owner;
    act(ben, s => s.commands.changeRegistry({ kind: "set", collection: "shots", ids: ["s1"], fields: {}, ownerName: "Cy" }));
    meet();
    const cy = owner();
    act(ann, s => s.commands.changeRegistry({ kind: "set", collection: "people", ids: [lastId(s.document().people)], fields: { name: "Cyd" } }));
    meet();
    for (const [direction, expected] of [["undo", "p1"], ["redo", cy], ["undo", "p1"]] as const) {
      assert.equal(ben.commands[direction]().kind, "written");
      meet();
      assert.deepEqual([names(), owner()], [["Jo", "Cyd"], expected]);
    }
    close();
  }
});

test("undoing a new picture in place of an older one brings the older one back beside the one a co-writer renamed", () => {
  for (const ids of ORDERS) {
    const { ann, ben, meet, close } = pair(ids);
    act(ben, gallery("c", "cup"));
    act(ben, gallery("d", "dish"));
    meet();
    act(ann, gallery("d", "bowl"));
    meet();
    assert.equal(ben.commands.undo().kind, "written");
    meet();
    assert.deepEqual(rowSlots(ann.document().rows[0] ?? {}).map(slot => slot.name).sort(), ["bowl", "cup"]);
    close();
  }
});
