import assert from "node:assert/strict";
import { test } from "node:test";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import {
  removeNativeComment, resolveNativeComment
} from "../../../../src/adapters/collab/native/comment-commands.ts";
import { moveNativeBlocks } from "../../../../src/adapters/collab/native/move-commands.ts";
import { clearNativeField, setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import { joinNativeRow, removeNativeRows, unjoinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import type { NativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { convertedScript } from "./helpers.ts";
import type { Delivery } from "./helpers.ts";
import {
  AUTHOR, COMMENT, IMAGE, REPLY, RESOLUTION, beatField, commentInput, createNativeComment, createNativeReply, expectedMint,
  freshRecordRead, recordCopies, recordRead, recordSnapshot, recordUndo, replyId, replyInput, setNativeCommentBody, unchangedRecord
} from "./record-harness.ts";
import { split } from "./structure-harness.ts";

const WRITTEN = { kind: "written" };
const orders: readonly Delivery[] = ["forward", "reverse", "twice", "shuffled", "state"];
const clients = [[4, 9], [9, 4], [4, 9, 7], [4, 7, 9], [9, 4, 7], [9, 7, 4], [7, 4, 9], [7, 9, 4]];

function races(run: (left: NativeScript, right: NativeScript, settle: (check: (script: NativeScript) => void) => void, third?: NativeScript) => void): void {
  for (const ids of clients) for (const delivery of orders) {
    const { scripts, net } = recordCopies(ids), [left, right, third] = scripts;
    assert.ok(left && right);
    const settle = (check: (script: NativeScript) => void): void => {
      const deliverers = delivery === "reverse" ? [...scripts].reverse() : scripts;
      for (const from of deliverers) for (const to of scripts) if (from !== to) net.deliver(from, to, delivery);
      for (const script of scripts) {
        check(script);
        assert.deepEqual(recordSnapshot(script), recordSnapshot(left));
        assert.deepEqual(recordRead(script), recordRead(left));
        assert.deepEqual(recordRead(script), freshRecordRead(script));
      }
    };
    try {
      for (const [index, script] of scripts.entries()) {
        assert.deepEqual(setNativeField(script, beatField("F", "writer-" + index), ids[index]), WRITTEN);
      }
      run(left, right, settle, third);
    } finally { for (const script of scripts) script.doc.destroy(); }
  }
}

test("concurrent field writes and whole bodies keep the highest client value on two and three author devices", () => {
  races((left, right, settle, third) => {
    const writes = ["ready", "shot", "todo"] as const;
    const writers = third ? [left, right, third] : [left, right];
    for (const [index, script] of writers.entries()) {
      if (index === 2) assert.deepEqual(setNativeField(script, beatField("B", "status"), "ready"), WRITTEN);
      assert.deepEqual(setNativeField(script, beatField("B", "status"), writes[index]), WRITTEN);
      assert.deepEqual(setNativeCommentBody(script, COMMENT, AUTHOR, "body " + index), WRITTEN);
      assert.deepEqual(setNativeCommentBody(script, REPLY, AUTHOR, "reply " + index), WRITTEN);
    }
    const winner = writers.findIndex(script => script.doc.clientID === Math.max(...writers.map(writer => writer.doc.clientID)));
    settle(script => {
      assert.equal(script.reader.row("B")?.fields.status, writes[winner]);
      const [comment] = script.reader.document().comments;
      assert.equal(comment?.body, "body " + winner);
      assert.equal(comment?.replies?.[0]?.body, "reply " + winner);
    });
  });
});

test("a field on a concurrently removed row stays stored and returns when the remover undoes", () => {
  races((left, right, settle) => {
    const undo = recordUndo(right);
    assert.deepEqual(setNativeField(left, beatField("B", "status"), "shot"), WRITTEN);
    assert.deepEqual(removeNativeRows(right, ["B"]), WRITTEN);
    settle(script => {
      assert.equal(script.reader.row("B"), null);
      assert.equal(script.roots.beats.get("B")?.get("status"), '"shot"');
      assert.ok(script.roots.visuals.has("B"));
      unchangedRecord(script, () => setNativeField(script, beatField("B", "status"), "ready"), "missing");
    });
    assert.ok(undo.undo());
    settle(script => {
      assert.equal(script.reader.row("B")?.fields.status, "shot");
      assert.equal(script.reader.row("B")?.audioText, "bravo");
    });
  });
});

test("a field follows its beat ID across a concurrent split, join or move", () => {
  for (const structure of ["split", "join", "move"]) races((left, right, settle) => {
    assert.deepEqual(setNativeField(left, beatField("B", "status"), "shot"), WRITTEN);
    let created: string | undefined;
    if (structure === "split") created = split(right, "B", 2);
    if (structure === "join") assert.deepEqual(joinNativeRow(right, "B", "A", " "), WRITTEN);
    if (structure === "move") assert.deepEqual(moveNativeBlocks(right, [{ kind: "beat", id: "B" }], { kind: "beat", id: "D" }), WRITTEN);
    settle(script => {
      assert.equal(script.roots.beats.get("B")?.get("status"), '"shot"');
      if (created) {
        assert.equal(script.reader.row("B")?.audioText, "br");
        assert.equal(script.reader.row(created)?.audioText, "avo");
        assert.equal(script.reader.row(created)?.fields.status, undefined);
      }
      if (structure === "join") {
        assert.equal(script.reader.row("B"), null);
        assert.deepEqual(script.reader.row("A")?.members, ["A", "B"]);
      }
      if (structure === "move") assert.deepEqual(script.reader.rows().map(row => row.id), ["A", "C", "B", "D", "E", "F"]);
      assert.equal(script.reader.row(structure === "join" ? "A" : "B")?.fields.status, "shot");
    });
  });
});

test("removing a comment hides a concurrent resolution and reply until removal is undone", () => {
  races((left, right, settle) => {
    const undo = recordUndo(right);
    assert.deepEqual(resolveNativeComment(left, COMMENT, RESOLUTION), WRITTEN);
    const reply = expectedMint(left, "rp");
    assert.deepEqual(createNativeReply(left, COMMENT.comment, replyInput("unseen")), { ...WRITTEN, created: reply });
    assert.deepEqual(removeNativeComment(right, COMMENT), WRITTEN);
    settle(script => {
      assert.deepEqual(script.reader.document().comments, []);
      assert.equal(script.roots.comments.get(COMMENT.comment)?.get("removed"), true);
      assert.ok(script.roots.replies.has(replyId(COMMENT.comment, reply)));
      unchangedRecord(script, () => removeNativeComment(script, { ...COMMENT, reply }), "missing");
    });
    assert.ok(undo.undo());
    settle(script => {
      const [comment] = script.reader.document().comments;
      assert.equal(comment?.resolved, true);
      assert.equal(comment.resolvedBy, RESOLUTION.by);
      assert.deepEqual(comment?.replies?.map(item => item.id), ["answer", reply]);
    });
  });
});

test("concurrent creations mint distinct comments and replies stay under the intended parent", () => {
  races((left, right, settle) => {
    const expected = [left, right].map((script, index) => {
      const id = expectedMint(script, "c"), body = "thread " + index;
      assert.deepEqual(createNativeComment(script, commentInput("same", body)), { ...WRITTEN, created: id });
      const reply = expectedMint(script, "rp"), answer = "answer " + index;
      assert.deepEqual(createNativeReply(script, id, replyInput("same", answer)), { ...WRITTEN, created: reply });
      return { id, body, reply, answer };
    });
    assert.notEqual(expected[0]?.id, expected[1]?.id);
    assert.notEqual(expected[0]?.reply, expected[1]?.reply);
    settle(script => {
      const comments = script.reader.document().comments;
      assert.equal(comments.length, 3);
      for (const { id, body, reply, answer } of expected) {
        const record = comments.find(comment => comment.id === id);
        assert.equal(record?.body, body);
        assert.deepEqual(record?.replies?.map(item => [item.id, item.body]), [[reply, answer]]);
      }
    });
  });
});

test("concurrent writes to different extra fields of one beat both survive a core reload", () => {
  races((left, right, settle) => {
    assert.deepEqual(setNativeField(left, beatField("A", "lens"), "wide"), WRITTEN);
    assert.deepEqual(setNativeField(right, beatField("A", "note"), { scene: 2 }), WRITTEN);
    settle(script => {
      const document = script.reader.document();
      for (const row of [document.rows[0], migrateRows(structuredClone(document)).rows[0]]) {
        assert.equal(row?.lens, "wide");
        assert.deepEqual(row?.note, { scene: 2 });
      }
    });
  });
});

test("concurrent writes to one extra field keep one value and the winner's undo leaves it empty", () => {
  races((left, right, settle) => {
    const winner = left.doc.clientID > right.doc.clientID ? left : right;
    const undo = recordUndo(winner), target = beatField("A", "lens");
    assert.deepEqual(setNativeField(left, target, "wide"), WRITTEN);
    assert.deepEqual(setNativeField(right, target, "tight"), WRITTEN);
    settle(script => assert.equal(script.reader.row("A")?.fields.lens, winner === left ? "wide" : "tight"));
    assert.ok(undo.undo());
    settle(script => assert.equal(Object.hasOwn(script.reader.row("A")?.fields ?? {}, "lens"), false));
  });
});

const OTHER_IMAGE = { ...IMAGE, sha256: "b".repeat(64) };
const POSTER = { href: "https://example.test/primary", poster: true };
const OTHER_POSTER = { href: "https://example.test/secondary", poster: true };
const GALLERY_RACES = [
  {
    name: "clear primary against annotation",
    initial: ["imageRef", IMAGE],
    left: ["imageRef", undefined],
    right: ["imageAnnotation", { imageRef: OTHER_IMAGE, marks: [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }] }]
  },
  {
    name: "replace primary against a matching named secondary",
    initial: ["imageRef", IMAGE],
    left: ["imageRef", OTHER_IMAGE],
    right: ["moreImages", [{ imageRef: OTHER_IMAGE, name: "Other" }]]
  },
  {
    name: "change primary poster against a matching secondary poster",
    initial: ["imageLinks", [POSTER]],
    left: ["imageLinks", [OTHER_POSTER]],
    right: ["moreImages", [{ links: [OTHER_POSTER] }]]
  },
  {
    name: "clear the last primary image against a secondary picture",
    initial: ["imageRef", IMAGE],
    left: ["imageRef", undefined],
    right: ["moreImages", [{ imageRef: OTHER_IMAGE }]]
  }
] as const;

for (const { name, initial, left: leftEdit, right: rightEdit } of GALLERY_RACES) {
  test("one whole gallery survives " + name, () => {
    races((left, right, settle) => {
      const [field, value] = initial;
      assert.deepEqual(setNativeField(left, beatField("A", field), value), WRITTEN);
      settle(script => assert.deepEqual(script.reader.row("A")?.fields[field], value));
      for (const [writer, [field, value]] of [[left, leftEdit], [right, rightEdit]] as const) {
        const target = beatField("A", field);
        const outcome = value === undefined ? clearNativeField(writer, target) : setNativeField(writer, target, value);
        assert.deepEqual(outcome, WRITTEN);
        assert.deepEqual(writer.reader.row("A")?.fields[field], value === undefined ? null : value);
        const own = writer.reader.document();
        assert.deepEqual(migrateRows(structuredClone(own)).rows[0], own.rows[0]);
      }
      const winner = left.doc.clientID > right.doc.clientID ? left : right;
      const gallery = winner.roots.beats.get("A")?.get("gallery"), winningRow = winner.reader.document().rows[0];
      assert.equal(typeof gallery, "string");
      settle(script => {
        const document = script.reader.document();
        assert.equal(script.roots.beats.get("A")?.get("gallery"), gallery);
        assert.deepEqual(document.rows[0], winningRow);
        assert.deepEqual(migrateRows(structuredClone(document)).rows[0], winningRow);
      });
    });
  });
}

test("gallery race winner's undo leaves the whole key absent and redo restores its exact value", () => {
  races((left, right, settle) => {
    const winner = left.doc.clientID > right.doc.clientID ? left : right;
    left.roots.beats.get("A")?.delete("gallery");
    settle(script => assert.equal(script.roots.beats.get("A")?.has("gallery"), false));
    const history = recordUndo(winner);
    assert.deepEqual(setNativeField(left, beatField("A", "imageRef"), IMAGE), WRITTEN);
    assert.deepEqual(setNativeField(right, beatField("A", "imageRef"), OTHER_IMAGE), WRITTEN);
    const stored = winner.roots.beats.get("A")?.get("gallery");
    assert.equal(typeof stored, "string");
    settle(script => assert.equal(script.roots.beats.get("A")?.get("gallery"), stored));
    assert.ok(history.undo());
    settle(script => {
      assert.equal(script.roots.beats.get("A")?.has("gallery"), false);
      assert.equal(script.reader.document().rows[0]?.imageRef, undefined);
      assert.equal(migrateRows(structuredClone(script.reader.document())).rows[0]?.imageRef, null);
    });
    assert.ok(history.redo());
    settle(script => assert.equal(script.roots.beats.get("A")?.get("gallery"), stored));
  });
});

const HREF_ONLY = [{ href: "https://example.test/video" }];

function checkRetainedSecondaryLink(script: NativeScript): void {
  const document = script.reader.document(), row = document.rows[0];
  assert.ok(row);
  assert.deepEqual(row.imageRef, IMAGE);
  assert.deepEqual(row.imageLinks, HREF_ONLY);
  assert.equal(Object.hasOwn(row, "moreImages"), false);
  assert.deepEqual(script.reader.row("A")?.fields.imageLinks, HREF_ONLY);
  assert.equal(script.reader.row("A")?.fields.moreImages, undefined);
  assert.deepEqual(script.reader.problems(), []);
  const reloaded = migrateRows(structuredClone(document));
  assert.deepEqual(reloaded.rows[0], row);
  const reimported = convertedScript(reloaded, 20);
  try {
    assert.deepEqual(reimported.reader.document().rows[0], row);
  } finally { reimported.doc.destroy(); }
}

test("a write followed by a join keeps a links-only cover through core reload", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
  assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), HREF_ONLY), WRITTEN);
  assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
  checkRetainedSecondaryLink(script);
  assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
  assert.deepEqual(script.reader.row("B")?.fields.imageLinks, HREF_ONLY);
  assert.deepEqual(script.reader.problems(), []);
  script.doc.destroy();
});

test("renaming the head image on a joined row preserves a member's cover links", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  try {
    assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
    assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), HREF_ONLY), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    assert.equal(script.reader.row("A")?.fields.moreImages, undefined);
    assert.equal(Object.hasOwn(script.reader.document().rows[0] ?? {}, "moreImages"), false);
    assert.deepEqual(setNativeField(script, beatField("A", "imageName"), "Primary"), WRITTEN);
    assert.equal(script.reader.row("A")?.fields.imageName, "Primary");
    assert.equal(script.reader.document().rows[0]?.imageName, "Primary");
    checkRetainedSecondaryLink(script);
  } finally { script.doc.destroy(); }
});

test("concurrent head image and member link writes preserve a links-only cover through core reload", () => {
  races((left, right, settle) => {
    assert.deepEqual(joinNativeRow(left, "B", "A", " "), WRITTEN);
    settle(script => assert.deepEqual(script.reader.row("A")?.members, ["A", "B"]));
    const image = beatField("A", "imageRef");
    assert.deepEqual(setNativeField(left, image, IMAGE), WRITTEN);
    assert.deepEqual(setNativeField(right, beatField("B", "imageLinks"), HREF_ONLY), WRITTEN);
    assert.deepEqual(right.reader.row("A")?.fields.imageLinks, HREF_ONLY);
    assert.deepEqual(setNativeField(right, image, IMAGE), WRITTEN);
    settle(checkRetainedSecondaryLink);
  });
});

test("joined row galleries round-trip through core reload across links, attachments, posters and empty galleries", () => {
  const attachment = { name: "notes.pdf", size: 123 };
  const cases: readonly {
    readonly name: string;
    readonly setup: (script: NativeScript) => void;
    readonly expected: Readonly<Record<string, unknown>>;
    readonly problems: readonly { readonly kind: string; readonly where: string }[];
  }[] = [
    {
      name: "links-only member cover projected onto the primary picture",
      setup: script => {
        assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
        assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), HREF_ONLY), WRITTEN);
      },
      expected: { imageRef: IMAGE, imageLinks: HREF_ONLY },
      problems: []
    },
    {
      name: "member file attachment folded into primary imageLinks",
      setup: script => {
        assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
        assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), [attachment]), WRITTEN);
      },
      expected: { imageRef: IMAGE, imageLinks: [attachment] },
      problems: []
    },
    {
      name: "member poster kept in moreImages",
      setup: script => {
        assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
        assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), [POSTER]), WRITTEN);
      },
      expected: { imageRef: IMAGE, moreImages: [{ links: [POSTER] }] },
      problems: []
    },
    {
      name: "duplicate member poster collapsed into primary",
      setup: script => {
        assert.deepEqual(setNativeField(script, beatField("A", "imageLinks"), [POSTER]), WRITTEN);
        assert.deepEqual(setNativeField(script, beatField("B", "imageLinks"), [POSTER]), WRITTEN);
      },
      expected: { imageRef: null, imageLinks: [POSTER] },
      problems: []
    },
    {
      name: "joined members without stored gallery keys still expose imageRef: null",
      setup: script => {
        script.roots.beats.get("A")?.delete("gallery");
        script.roots.beats.get("B")?.delete("gallery");
      },
      expected: { imageRef: null },
      problems: []
    }
  ];
  const galleryKeys = ["imageRef", "imageName", "imageAnnotation", "imageLinks", "moreImages"] as const;
  const pickGallery = (row: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    Object.fromEntries(galleryKeys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
  for (const item of cases) {
    const { scripts: [script] } = recordCopies([5]);
    assert.ok(script);
    try {
      item.setup(script);
      assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN, item.name);
      const document = script.reader.document(), row = document.rows[0];
      assert.ok(row, item.name);
      assert.deepEqual(pickGallery(row), item.expected, item.name);
      assert.deepEqual(script.reader.problems(), item.problems, item.name);
      const reloaded = migrateRows(structuredClone(document));
      assert.deepEqual(reloaded.rows[0], row, item.name + ": core reload");
      const reimported = convertedScript(reloaded, 20);
      try {
        assert.deepEqual(reimported.reader.document().rows[0], row, item.name + ": reimport");
      } finally { reimported.doc.destroy(); }
    } finally { script.doc.destroy(); }
  }
});

test("concurrent picture additions to one beat keep one whole picture list in both client orders", () => {
  races((left, right, settle) => {
    const leftImage = { ...IMAGE, sha256: "b".repeat(64) }, rightImage = { ...IMAGE, sha256: "c".repeat(64) };
    assert.deepEqual(setNativeField(left, beatField("A", "imageRef"), IMAGE), WRITTEN);
    settle(script => assert.deepEqual(script.reader.row("A")?.fields.imageRef, IMAGE));
    for (const [script, image] of [[left, leftImage], [right, rightImage]] as const) {
      assert.deepEqual(setNativeField(script, beatField("A", "moreImages"), [{ imageRef: image }]), WRITTEN);
    }
    const winner = left.doc.clientID > right.doc.clientID ? leftImage : rightImage;
    settle(script => {
      assert.deepEqual(script.reader.row("A")?.fields.imageRef, IMAGE);
      assert.deepEqual(script.reader.row("A")?.fields.moreImages, [{ imageRef: winner }]);
    });
  });
});

test("a body edit and a resolution on different copies keep both values", () => {
  races((left, right, settle) => {
    for (const target of [COMMENT, REPLY]) {
      assert.deepEqual(setNativeCommentBody(left, target, AUTHOR, "edited"), WRITTEN);
      assert.deepEqual(resolveNativeComment(right, target, RESOLUTION), WRITTEN);
    }
    settle(script => {
      const [comment] = script.reader.document().comments;
      for (const record of [comment, comment?.replies?.[0]]) {
        assert.equal(record?.body, "edited");
        assert.equal(record?.resolved, true);
        assert.equal(record?.resolvedBy, RESOLUTION.by);
        assert.equal(record?.resolvedAt, RESOLUTION.at);
      }
    });
  });
});
