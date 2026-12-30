import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import type { ValidatedDocument } from "../../../../src/core/document/validated.ts";
import { arrangePackets, sharedState } from "../native/helpers.ts";
import type { Delivery } from "../native/helpers.ts";
import { AUTHOR, COMMENT, IMAGE, REPLY, beatField, commentInput, replyInput } from "../native/record-harness.ts";
import { anchor, written } from "../native/restore-harness.ts";
import { openLive } from "./fixtures.ts";

after(() => { dom.window.close(); });

type Session = ReturnType<typeof openLive>;
type Outcome = { readonly kind: string; readonly reason?: string };

const OTHER = { ...IMAGE, sha256: "b".repeat(64) }, THIRD = { ...IMAGE, sha256: "c".repeat(64) };
const POSTER = { href: "https://example.test/primary", poster: true };
const OTHER_POSTER = { href: "https://example.test/secondary", poster: true };
const gallery = (id = "A") => ({ kind: "gallery", id }) as const;
const GALLERY_KEYS = ["imageRef", "imageName", "imageAnnotation", "imageLinks", "moreImages"];

function source(fields: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {}): ValidatedDocument {
  return migrateRows(structuredClone({
    schema: 2, title: "Fields", docId: "doc-fields", rev: 0,
    rows: ["alpha", "bravo", "charlie", "delta"].map((audioText, at) => ({ id: "ABCD"[at], audioText, visualText: "", ...fields["ABCD"[at] ?? ""] })),
    sections: [{ id: "H", name: "Scene", firstSceneId: "C" }],
    comments: [{ ...commentInput("thread"), replies: [replyInput("answer")], resolved: false, kind: "anchor" }], people: [], productionTags: [], brollShots: []
  }));
}

function open(fields?: Parameters<typeof source>[0]): Session {
  return openLive(sharedState(source(fields)), 5);
}

function untouched(copy: Session, run: () => Outcome, reason?: string): void {
  const before = copy.encodeState();
  assert.deepEqual(run(), reason ? { kind: "refused", reason } : { kind: "unchanged" });
  assert.deepEqual(copy.encodeState(), before);
}

const row = (copy: Session, id = "A") => copy.document().rows.find(item => item.id === id);

function pictures(copy: Session, id = "A"): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row(copy, id) ?? {}).filter(([key]) => GALLERY_KEYS.includes(key)));
}

function savedTheSame(copy: Session): void {
  const document = copy.document();
  assert.deepEqual(migrateRows(structuredClone(document)).rows, document.rows);
}

const WRITERS = [[4, 9], [9, 4], [4, 9, 7], [4, 7, 9], [9, 4, 7], [9, 7, 4], [7, 4, 9], [7, 9, 4]];
const ORDERS: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];

function network(state: Uint8Array, ids: readonly number[], order: Delivery) {
  const copies = ids.map(id => openLive(state, id)), logs = copies.map(() => [] as Uint8Array[]), read = new Map<string, number>();
  copies.forEach((copy, at) => { copy.ydoc.on("update", (update: Uint8Array, origin: unknown) => { if (origin !== "peer") logs[at]?.push(update); }); });
  return { copies, settle() {
    for (let round = 0, moved = true; moved; round++) {
      assert.ok(round < 8, "the copies settle");
      moved = false;
      for (const from of order === "reverse" ? [...copies.keys()].reverse() : copies.keys()) for (const to of copies.keys()) {
        const log = logs[from], sender = copies[from], receiver = copies[to], pair = from + ">" + to, seen = read.get(pair) ?? 0;
        assert.ok(log && sender && receiver);
        if (from === to || seen === log.length) continue;
        moved = true;
        read.set(pair, log.length);
        const packets = order === "state" ? [Y.encodeStateAsUpdate(sender.ydoc, Y.encodeStateVector(receiver.ydoc))]
          : arrangePackets(log.slice(seen), order, from + to + log.length);
        const client = receiver.ydoc.clientID;
        for (const packet of packets) Y.applyUpdate(receiver.ydoc, packet, "peer");
        // why: Yjs draws a random id for a copy that writes while it receives, and ids decide which concurrent edit wins
        receiver.ydoc.clientID = client;
      }
    }
  } };
}

function race(run: (left: Session, right: Session, settle: () => void, third?: Session) => void, fields?: Parameters<typeof source>[0]): void {
  const state = sharedState(source(fields));
  for (const ids of WRITERS) for (const order of ORDERS) {
    const { copies, settle } = network(state, ids, order), [left, right, third] = copies;
    assert.ok(left && right);
    try {
      if (third) written(third.commands.setField(beatField("D", "status"), "ready"));
      run(left, right, () => {
        settle();
        for (const copy of copies) assert.deepEqual(copy.document(), left.document(), "copies agree");
        const late = openLive(left.encodeState(), 77);
        try { assert.deepEqual(late.document(), left.document(), "a later opening agrees"); } finally { late.close(); }
      }, third);
    } finally { for (const copy of copies) copy.close(); }
  }
}

test("a beat field refuses a value of the wrong kind and a name that is not a field, and an equal write changes nothing", () => {
  const copy = open();
  try {
    for (const [field, value] of [["status", "finished"], ["lengthSeconds", -1], ["lengthSeconds", 1.5], ["lengthSeconds", 86401],
      ["lengthSeconds", NaN], ["lengthSeconds", "12"], ["paragraphStart", "yes"], ["beatArchived", 1]] as const) {
      untouched(copy, () => copy.commands.setField(beatField("A", field), value), "value");
    }
    for (const field of ["rank", "joined", "removed", "id", "audioText", "visualText", "updatedAt", "updatedBy", "visualImage", "", "\ud800"]) {
      untouched(copy, () => copy.commands.setField(beatField("A", field), "value"), "value");
      untouched(copy, () => copy.commands.clearField(beatField("A", field)), "value");
    }
    for (const field of ["rank", "removed", "name", "note"]) {
      const target = { kind: "heading", id: "H", field } as const;
      assert.equal(copy.commands.setField(target, "value").kind, "refused");
      assert.equal(copy.commands.clearField(target).kind, "refused");
    }
    untouched(copy, () => copy.commands.clearField(beatField("A", "lengthSeconds")));
    written(copy.commands.setField(beatField("A", "status"), "ready"));
    untouched(copy, () => copy.commands.setField(beatField("A", "status"), "ready"));
    written(copy.commands.removeRows(["B"]));
    for (const id of ["B", "missing"]) {
      untouched(copy, () => copy.commands.setField(beatField(id, "status"), "ready"), "missing");
      untouched(copy, () => copy.commands.clearField(beatField(id, "status")), "missing");
      untouched(copy, () => copy.commands.setField(gallery(id), { imageRef: IMAGE }), "missing");
    }
  } finally { copy.close(); }
});

test("setting and clearing a field are steps of their own, and Undo leaves a co-writer's field alone", () => {
  race((left, right, settle) => {
    const target = beatField("A", "lengthSeconds");
    const check = (length: number | undefined) => {
      settle();
      assert.equal(row(left)?.lengthSeconds ?? undefined, length);
      assert.equal(row(left)?.status, "ready");
    };
    written(left.commands.setField(target, 12));
    written(right.commands.setField(beatField("A", "status"), "ready"));
    settle();
    written(left.commands.clearField(target));
    check(undefined);
    written(left.commands.undo());
    check(12);
    written(left.commands.undo());
    check(undefined);
    assert.equal(left.commands.undo().kind, "unchanged");
    written(left.commands.redo());
    check(12);
    written(left.commands.redo());
    check(undefined);
    assert.equal(left.commands.redo().kind, "unchanged");
  });
});

test("two or three people setting one field, comment or reply at once keep the value of the highest client", () => {
  race((left, right, settle, third) => {
    const values = ["ready", "shot", "todo"], writers = third ? [left, right, third] : [left, right];
    for (const [index, writer] of writers.entries()) {
      if (index === 2) written(writer.commands.setField(beatField("B", "status"), "ready"));
      written(writer.commands.setField(beatField("B", "status"), values[index]));
      written(writer.commands.setCommentBody(COMMENT, "body " + index, AUTHOR));
      written(writer.commands.setCommentBody(REPLY, "reply " + index, AUTHOR));
    }
    const winner = writers.findIndex(writer => writer.ydoc.clientID === Math.max(...writers.map(other => other.ydoc.clientID)));
    settle();
    assert.equal(row(left, "B")?.status, values[winner]);
    const [comment] = left.document().comments;
    assert.equal(comment?.body, "body " + winner);
    assert.equal(comment?.replies?.[0]?.body, "reply " + winner);
  });
});

test("a status set while a co-writer removes the beat is back when the removal is undone", () => {
  race((left, right, settle) => {
    written(left.commands.setField(beatField("B", "status"), "shot"));
    written(right.commands.removeRows(["B"]));
    settle();
    assert.equal(row(left, "B"), undefined);
    written(right.commands.undo());
    settle();
    assert.equal(row(left, "B")?.status, "shot");
    assert.equal(row(left, "B")?.audioText, "bravo");
  });
});

for (const structure of ["split", "join", "move"] as const) {
  test(`a status set while a co-writer makes a ${structure} stays with the beat's words`, () => {
    race((left, right, settle) => {
      written(left.commands.setField(beatField("B", "status"), "shot"));
      if (structure === "split") {
        const { created } = written(right.commands.splitRow(anchor(right, 2, 2, "B")));
        settle();
        assert.deepEqual([row(left, "B")?.audioText, row(left, created)?.audioText], ["br", "avo"]);
        assert.equal(row(left, "B")?.status, "shot");
        assert.notEqual(row(left, created)?.status, "shot");
      } else if (structure === "join") {
        written(right.commands.joinRow("B", "A", " "));
        settle();
        assert.equal(row(left, "B"), undefined);
        assert.equal(row(left)?.audioText, "alpha bravo");
      } else {
        written(right.commands.moveBlocks([{ kind: "beat", id: "B" }], { kind: "beat", id: "D" }));
        settle();
        assert.deepEqual(left.document().rows.map(item => item.id), ["A", "C", "B", "D"]);
        assert.equal(row(left, "B")?.status, "shot");
      }
    });
  });
}

test("a gallery write refuses values the file would change, and an equal gallery changes nothing", () => {
  const copy = open();
  try {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const value of [
      { imageRef: { sha256: IMAGE.sha256 } }, { imageRef: null, imageName: "No picture" },
      { imageRef: IMAGE, imageAnnotation: { imageRef: IMAGE, marks: [false] } }, { imageRef: null, imageLinks: [{ href: "javascript:alert(1)" }] },
      { imageRef: null, imageLinks: [{ name: "file", location: { path: "local" } }] }, { imageRef: IMAGE, moreImages: [{}] },
      { imageRef: null, imageLinks: [{ name: "clip.mp4", location: { kind: "bundled", name: "clip.mp4" } }] },
      { imageRef: IMAGE, moreImages: [{ imageRef: OTHER }, { imageRef: OTHER }] }, { imageRef: IMAGE, other: true }, cyclic, null, "picture", [IMAGE]
    ]) untouched(copy, () => copy.commands.setField(gallery(), value), "value");
    untouched(copy, () => copy.commands.clearField(gallery()), "value");
    written(copy.commands.setField(gallery(), { imageRef: IMAGE }));
    untouched(copy, () => copy.commands.setField(gallery(), { imageRef: IMAGE }));
  } finally { copy.close(); }
});

const links = (count: number, id = "") => Array.from({ length: count }, (_, index) => ({ href: "https://example.test/" + id + index }));

test("a gallery write can bring a beat that is over the link limit down, and cannot raise it again", () => {
  const all = links(22), copy = open({ A: { imageRef: IMAGE, imageLinks: all } });
  try {
    assert.deepEqual(row(copy)?.imageLinks, all);
    written(copy.commands.setField(gallery(), { imageRef: IMAGE, imageLinks: all.slice(0, 21) }));
    untouched(copy, () => copy.commands.setField(gallery(), { imageRef: IMAGE, imageLinks: all }), "value");
    assert.deepEqual(row(copy)?.imageLinks, all.slice(0, 21));
    untouched(copy, () => copy.commands.setField(gallery("B"), { imageRef: null, imageLinks: links(21) }), "value");
  } finally { copy.close(); }
});

test("a beat with 20 links refuses a new picture until a link is gone", () => {
  const all = links(20), copy = open({ A: { imageLinks: all } });
  try {
    untouched(copy, () => copy.commands.setField(gallery(), { imageRef: IMAGE, imageLinks: all }), "value");
    written(copy.commands.setField(gallery(), { imageRef: null, imageLinks: all.slice(0, 19) }));
    written(copy.commands.setField(gallery(), { imageRef: IMAGE, imageLinks: all.slice(0, 19) }));
  } finally { copy.close(); }
});

test("a gallery command and a file with the same pictures read the same, and Undo and Redo step through each change", () => {
  const steps: readonly Readonly<Record<string, unknown>>[] = [
    { imageRef: IMAGE }, { imageRef: IMAGE, moreImages: [{ imageRef: OTHER, name: "Other" }] },
    { imageRef: IMAGE, imageName: "Frame", moreImages: [{ imageRef: OTHER, name: "Other" }] }
  ];
  const copy = open(), file = open({ A: steps[2] ?? {} });
  try {
    const seen = [pictures(copy)];
    for (const step of steps) { written(copy.commands.setField(gallery(), step)); seen.push(pictures(copy)); }
    assert.deepEqual(seen.at(-1), pictures(file));
    for (const expected of seen.slice(0, -1).reverse()) { written(copy.commands.undo()); assert.deepEqual(pictures(copy), expected); }
    for (const expected of seen.slice(1)) { written(copy.commands.redo()); assert.deepEqual(pictures(copy), expected); }
  } finally { copy.close(); file.close(); }
});

for (const [name, initial, one, two, expected] of [
  ["the cover is cleared while a co-writer draws on a new one", { imageRef: IMAGE },
    { imageRef: null }, { imageRef: IMAGE, imageAnnotation: { imageRef: OTHER, marks: [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }] } }, null],
  ["the cover is replaced by a picture a co-writer adds under a name", { imageRef: IMAGE },
    { imageRef: OTHER }, { imageRef: IMAGE, moreImages: [{ imageRef: OTHER, name: "Other" }] }, null],
  ["the cover's video is changed to one a co-writer adds beside it", { imageRef: null, imageLinks: [POSTER] },
    { imageRef: null, imageLinks: [OTHER_POSTER] }, { imageRef: null, imageLinks: [POSTER], moreImages: [{ links: [OTHER_POSTER] }] }, null],
  ["the only picture is cleared while a co-writer adds another", { imageRef: IMAGE },
    { imageRef: null }, { imageRef: IMAGE, moreImages: [{ imageRef: OTHER }] }, { imageRef: OTHER }],
  ["two people each add a picture", { imageRef: IMAGE },
    { imageRef: IMAGE, moreImages: [{ imageRef: OTHER }] }, { imageRef: IMAGE, moreImages: [{ imageRef: THIRD }] }, "both"]
] as const) {
  test("copies agree and the file reads the same when " + name, () => {
    race((left, right, settle) => {
      written(left.commands.setField(gallery(), one));
      written(right.commands.setField(gallery(), two));
      settle();
      savedTheSame(left);
      const shown = pictures(left);
      if (expected === "both") {
        assert.deepEqual(shown.imageRef, IMAGE);
        assert.deepEqual((shown.moreImages as { imageRef: typeof IMAGE }[]).map(item => item.imageRef.sha256).sort(), [OTHER.sha256, THIRD.sha256]);
      } else if (expected) assert.deepEqual(shown, expected);
      written(left.commands.undo());
      settle();
      written(right.commands.undo());
      settle();
      assert.deepEqual(pictures(left), pictures(open({ A: initial })));
    }, { A: initial });
  });
}

const HREF = [{ href: "https://example.test/video" }], FILE = [{ name: "notes.pdf", size: 123 }];

for (const [name, a, b, expected] of [
  ["a plain link goes to the upper beat's cover", { imageRef: IMAGE }, { imageLinks: HREF }, { imageRef: IMAGE, imageLinks: HREF }],
  ["a file goes to the upper beat's cover", { imageRef: IMAGE }, { imageLinks: FILE }, { imageRef: IMAGE, imageLinks: FILE }],
  ["a video keeps a place of its own", { imageRef: IMAGE }, { imageLinks: [POSTER] }, { imageRef: IMAGE, moreImages: [{ links: [POSTER] }] }],
  ["the same video is shown once", { imageLinks: [POSTER] }, { imageLinks: [POSTER] }, { imageRef: null, imageLinks: [POSTER] }],
  ["nothing is added to two beats without pictures", {}, {}, { imageRef: null }]
] as const) {
  test("joining beats with pictures: " + name + ", also in the saved file and after Undo", () => {
    race((left, _right, settle) => {
      const before = [pictures(left), pictures(left, "B")];
      written(left.commands.joinRow("B", "A", " "));
      settle();
      assert.deepEqual(pictures(left), expected);
      savedTheSame(left);
      written(left.commands.undo());
      settle();
      assert.deepEqual([pictures(left), pictures(left, "B")], before);
    }, { A: a, B: b });
  });
}

test("a joined beat accepts more pictures and a new cover name, and its links stay where they were", () => {
  const copy = open({ A: { imageRef: IMAGE, imageLinks: FILE }, B: { imageRef: OTHER, imageLinks: HREF } });
  try {
    written(copy.commands.joinRow("B", "A", " "));
    const joined = pictures(copy);
    assert.deepEqual(joined.imageLinks, FILE);
    const next = { ...joined, imageName: "Cover", moreImages: [...joined.moreImages as object[], { imageRef: THIRD }] };
    written(copy.commands.setField(gallery(), next));
    assert.deepEqual(pictures(copy), next);
    written(copy.commands.undo());
    assert.deepEqual(pictures(copy), joined);
  } finally { copy.close(); }
});

test("a join is refused when the two beats hold more links on one video than a beat may", () => {
  const video = { href: "https://example.test/watch", poster: true };
  const copy = open({ A: { imageRef: IMAGE, imageLinks: [video, ...links(10, "a")] }, B: { imageRef: IMAGE, imageLinks: [video, ...links(10, "b")] } });
  try {
    const before = copy.encodeState();
    assert.equal(copy.commands.joinRow("B", "A", " ").kind, "refused");
    assert.deepEqual(copy.encodeState(), before);
  } finally { copy.close(); }
});
