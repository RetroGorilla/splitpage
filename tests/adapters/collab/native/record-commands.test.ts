import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { convertedScript, edit } from "./helpers.ts";
import {
  createNativeComment as createComment, removeNativeComment, reopenNativeComment, resolveNativeComment
} from "../../../../src/adapters/collab/native/comment-commands.ts";
import { removeNativeHeading } from "../../../../src/adapters/collab/native/heading-commands.ts";
import { clearNativeField, setNativeField } from "../../../../src/adapters/collab/native/record-commands.ts";
import { joinNativeRow, removeNativeRows, unjoinNativeRow } from "../../../../src/adapters/collab/native/structure-commands.ts";
import {
  AT, AUTHOR, BODY_PORTS, COMMENT, IMAGE, REPLY, RESOLUTION, beatField, beatStep, checkRecordStep, commentInput, fullUpdate, headingField,
  createNativeComment, createNativeReply, expectedMint, fileKey, recordCopies, recordRead, recordSnapshot, recordUndo, replyId, replyInput, setNativeCommentBody,
  threadSteps, unchangedRecord
} from "./record-harness.ts";
import type { RecordStep, RecordTestRead } from "./record-harness.ts";
import { anchorNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";

const WRITTEN = { kind: "written" };

test("a native join refuses when two galleries union to 21 links on one video", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const poster = { href: "https://example.test/watch", poster: true };
    for (const id of ["A", "B"]) {
      assert.deepEqual(setNativeField(script, { kind: "gallery", id }, { imageRef: IMAGE, imageLinks: [poster,
        ...Array.from({ length: 10 }, (_, i) => ({ href: "https://example.test/" + id + i }))] }), WRITTEN);
    }
    const bytes = Y.encodeStateAsUpdate(script.doc);
    assert.equal(joinNativeRow(script, "B", "A", " ").kind, "refused");
    assert.deepEqual(Y.encodeStateAsUpdate(script.doc), bytes);
  } finally { script.doc.destroy(); }
});

test("an editor status updates the joined members and refuses a duration, status or gallery write aimed at a hidden member", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    assert.deepEqual(setNativeField(script, beatField("B", "status"), "shot"), WRITTEN);
    assert.deepEqual(setNativeField(script, beatField("B", "lengthSeconds"), 42), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    const duration = { kind: "editor-beat", id: "B", field: "lengthSeconds" } as const;
    unchangedRecord(script, () => setNativeField(script, duration, 19), "missing");
    unchangedRecord(script, () => clearNativeField(script, duration), "missing");
    unchangedRecord(script, () => setNativeField(script, { kind: "editor-beat", id: "B", field: "status" }, "ready"), "missing");
    unchangedRecord(script, () => setNativeField(script, { kind: "gallery", id: "B" }, { imageRef: IMAGE }), "missing");
    assert.deepEqual(setNativeField(script, { kind: "editor-beat", id: "A", field: "status" }, "ready"), WRITTEN);
    assert.equal(script.reader.row("A")?.fields.status, "ready");
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    assert.equal(script.reader.row("B")?.fields.status, "ready");
    assert.equal(script.reader.row("B")?.fields.lengthSeconds, 42);
  } finally { script.doc.destroy(); }
});

test("whole gallery writes refuse noncanonical inputs and corrupt stored values, and leave equal values alone", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const target = { kind: "gallery", id: "A" } as const;
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE }), WRITTEN);
    unchangedRecord(script, () => setNativeField(script, target, { imageRef: IMAGE }));
    unchangedRecord(script, () => setNativeField(script, target, { imageRef: null, imageName: "No picture" }), "value");
    const record = script.roots.beats.get("A");
    assert.ok(record);
    record.set("gallery", "not JSON");
    unchangedRecord(script, () => setNativeField(script, target, { imageRef: IMAGE }), "stored");
  } finally { script.doc.destroy(); }
});

for (const stage of ["before", "after"]) test(`whole gallery checks the joined projection ${stage} an edit independently`, () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const other = stage === "before" ? { ...IMAGE, sha256: "b".repeat(64) } : IMAGE;
    assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
    assert.deepEqual(setNativeField(script, beatField("B", "imageRef"), other), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    const before = { imageRef: IMAGE };
    const after = stage === "before" ? { imageRef: IMAGE, moreImages: [{ imageRef: other }] } : { imageRef: null };
    if (stage === "before") {
      assert.notDeepEqual(script.reader.previewJoinedGallery("A", before), before);
      assert.deepEqual(script.reader.previewJoinedGallery("A", after), after);
    } else {
      assert.deepEqual(script.reader.previewJoinedGallery("A", before), before);
      assert.notDeepEqual(script.reader.previewJoinedGallery("A", after), after);
    }
    unchangedRecord(script, () => setNativeField(script, { kind: "gallery", id: "A" }, after), "value");
  } finally { script.doc.destroy(); }
});

test("a joined gallery accepts only the added pictures and leaves the original members intact", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const target = { kind: "gallery", id: "A" } as const;
    const other = { ...IMAGE, sha256: "b".repeat(64) };
    const extra = { ...IMAGE, sha256: "c".repeat(64) };
    const links = [{ href: "https://example.test/shot" }];
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE, imageLinks: links }), WRITTEN);
    assert.deepEqual(setNativeField(script, { kind: "gallery", id: "B" }, { imageRef: other }), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    const album = { imageRef: IMAGE, imageLinks: links, moreImages: [{ imageRef: other }, { imageRef: extra }] };
    for (const invalid of [
      { ...album, imageName: "renamed" },
      { imageRef: IMAGE, moreImages: album.moreImages },
      { ...album, moreImages: [{ imageRef: extra }] },
      { ...album, moreImages: [...album.moreImages].reverse() }
    ]) unchangedRecord(script, () => setNativeField(script, target, invalid), "value");
    assert.deepEqual(setNativeField(script, target, album), WRITTEN);
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    const [a, b] = script.reader.document().rows;
    assert.deepEqual(a?.imageRef, IMAGE);
    assert.deepEqual(a?.imageLinks, links);
    assert.equal(a?.moreImages, undefined);
    assert.deepEqual(b?.imageRef, other);
    assert.deepEqual(b?.moreImages, [{ imageRef: extra }]);
  } finally { script.doc.destroy(); }
});

test("adding a joined picture preserves a cover file and the next member's ordinary link", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const target = { kind: "gallery", id: "A" } as const;
    const extra = { ...IMAGE, sha256: "c".repeat(64) };
    const file = { name: "notes.pdf", size: 1 };
    const link = { href: "https://example.test/B" };
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE, imageLinks: [file] }), WRITTEN);
    assert.deepEqual(setNativeField(script, { kind: "gallery", id: "B" }, { imageRef: null, imageLinks: [link] }), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    const after = { imageRef: IMAGE, imageLinks: [link, file], moreImages: [{ imageRef: extra }] };
    assert.deepEqual(setNativeField(script, target, after), WRITTEN);
    assert.deepEqual(script.reader.document().rows[0]?.imageLinks, [file, link]);
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    const [a, b] = script.reader.document().rows;
    assert.deepEqual(a?.imageLinks, [file]);
    assert.deepEqual(a?.moreImages, [{ imageRef: extra }]);
    assert.deepEqual(b?.imageLinks, [link]);
    assert.equal(b?.imageRef, null);
  } finally { script.doc.destroy(); }
});

test("a lower member's file stays with its picture when a joined album grows", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const target = { kind: "gallery", id: "A" } as const;
    const other = { ...IMAGE, sha256: "b".repeat(64) };
    const extra = { ...IMAGE, sha256: "c".repeat(64) };
    const links = [{ name: "notes.pdf", size: 1 }];
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE }), WRITTEN);
    assert.deepEqual(setNativeField(script, { kind: "gallery", id: "B" }, { imageRef: other, imageLinks: links }), WRITTEN);
    assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
    const after = { imageRef: IMAGE, imageLinks: links, moreImages: [{ imageRef: other }, { imageRef: extra }] };
    unchangedRecord(script, () => setNativeField(script, target, { ...after, imageLinks: [{ name: "other.pdf", size: 1 }] }), "value");
    assert.deepEqual(setNativeField(script, target, after), WRITTEN);
    assert.deepEqual(script.reader.document().rows[0]?.imageLinks, links);
    assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
    const [a, b] = script.reader.document().rows;
    assert.equal(a?.imageLinks, undefined);
    assert.deepEqual(b?.imageLinks, links);
    assert.deepEqual(b?.moreImages, [{ imageRef: extra }]);
  } finally { script.doc.destroy(); }
});

test("a comment range must name the same beat and cell as the comment", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const anchored = anchorNativeText(script, { beat: "A", cell: "narration" }, 0, 3);
    assert.equal(anchored.kind, "anchored");
    for (const target of [{ rowId: "B", field: "audioText" }, { rowId: "A", field: "visualText" }] as const) {
      const input = { ...commentInput("fresh"), ...target, range: anchored.range };
      unchangedRecord(script, () => createNativeComment(script, input), "anchor");
    }
  } finally { script.doc.destroy(); }
});

test("every record and thread command changes precisely its stored keys and its projection on writer and receiver", () => {
  const { scripts: [writer, receiver], net } = recordCopies();
  assert.ok(writer && receiver);
  const events: unknown[] = [];
  writer.doc.on("update", (_update: Uint8Array, origin: unknown) => { events.push(origin); });
  const annotation = { imageRef: { ...IMAGE, sha256: "b".repeat(64) }, marks: [{ kind: "pen", color: "#111111", width: 0.02, points: [0, 1] }] };
  const fields = {
    status: "ready", lengthSeconds: 0, paragraphStart: true, imageName: "Frame", imageAnnotation: annotation,
    imageLinks: [{ href: "https://example.test/video", poster: true }], moreImages: [{ imageRef: annotation.imageRef, name: "Other" }],
    custom: { nested: [null, true, "text"] }, extra: { status: "shot", visualImage: 42, unknownFileField: 42 },
    ['f:"status"']: "ordinary field"
  };
  const steps: RecordStep[] = [
    beatStep("imageRef", IMAGE),
    ...Object.entries(fields).flatMap(([field, value]) => [beatStep(field, value), beatStep(field, undefined)]),
    beatStep("imageRef", annotation.imageRef), beatStep("imageRef", undefined),
    ...threadSteps("new-thread", "000012V", "A &amp; B &lt; C\n<strong>bold</strong>")
  ];
  for (const step of steps) {
    const expectedStored = recordSnapshot(receiver), expectedRead: RecordTestRead = structuredClone(recordRead(receiver));
    step.expect(expectedStored, expectedRead, writer);
    events.length = 0;
    checkRecordStep(writer, step);
    assert.deepEqual(events, [writer.origin], step.name);
    net.settle("twice");
    assert.deepEqual(recordSnapshot(receiver), expectedStored, step.name);
    assert.deepEqual(recordRead(receiver), expectedRead, step.name);
    const document = structuredClone(expectedRead.document);
    const reimported = convertedScript(migrateRows(structuredClone(document)), 20);
    try {
      for (const row of document.rows) {
        if (!Object.hasOwn(row, "status")) row.status = "todo";
      }
      assert.deepEqual(reimported.reader.document(), document, step.name + ": file round trip");
    } finally { reimported.doc.destroy(); }
  }
  for (const script of [writer, receiver]) script.doc.destroy();
});

test("equal values and absent clears emit no update, including reordered objects", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const target = beatField("A", "custom");
  assert.deepEqual(setNativeField(script, target, { a: 1, b: [2, { c: true, d: null }] }), WRITTEN);
  unchangedRecord(script, () => setNativeField(script, target, { b: [2, { d: null, c: true }], a: 1 }));
  unchangedRecord(script, () => clearNativeField(script, beatField("A", "absent")));
  unchangedRecord(script, () => setNativeField(script, beatField("A", "status"), "todo"));
  unchangedRecord(script, () => setNativeCommentBody(script, COMMENT, AUTHOR, "original"));
  unchangedRecord(script, () => setNativeCommentBody(script, REPLY, AUTHOR, "reply"));
  unchangedRecord(script, () => reopenNativeComment(script, COMMENT));
  unchangedRecord(script, () => reopenNativeComment(script, REPLY));
  assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { ...RESOLUTION, by: "Carol" }));
  const read = script.reader.row("A")?.fields.custom as { b: object[] };
  assert.ok(Object.isFrozen(read) && Object.isFrozen(read.b) && Object.isFrozen(read.b[1]));
  const document = script.reader.document();
  assert.ok(Object.isFrozen(document.comments) && Object.isFrozen(document.comments[0]?.replies?.[0]));
  script.doc.destroy();
});

test("malformed values, reserved fields and stale rows or headings refuse without changing the full update", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const invalid: readonly (readonly [string, unknown])[] = [
    ["status", "finished"], ["lengthSeconds", -1], ["lengthSeconds", 1.5], ["lengthSeconds", 86401], ["paragraphStart", false],
    ["imageRef", { sha256: IMAGE.sha256 }], ["imageName", "\ud800"], ["imageAnnotation", { imageRef: IMAGE, marks: [false] }],
    ["imageLinks", [{ href: "javascript:alert(1)" }]], ["imageLinks", [{ name: "file", location: { path: "local" } }]],
    ["moreImages", [{}]], ["custom", cyclic], ["custom", NaN], ["custom", new Date()],
    ["custom", { key: undefined }], ["custom", ["\ud800"]], ["custom", new Array<unknown>(1)]
  ];
  for (const [field, value] of invalid) unchangedRecord(script, () => setNativeField(script, beatField("A", field), value), "value");
  for (const field of ["rank", "joined", "id", "audioText", "visualText", "updatedAt", "updatedBy"]) {
    unchangedRecord(script, () => clearNativeField(script, beatField("A", field)), "value");
  }
  for (const field of ["rank", "removed", "id", "name", "firstSceneId", "note"]) {
    unchangedRecord(script, () => setNativeField(script, headingField(field), "value"), "value");
    unchangedRecord(script, () => clearNativeField(script, headingField(field)), "value");
  }
  assert.deepEqual(removeNativeRows(script, ["B"]), WRITTEN);
  script.roots.beats.delete("C");
  script.roots.visuals.delete("D");
  for (const id of ["missing", "B", "C", "D"]) {
    unchangedRecord(script, () => setNativeField(script, beatField(id, "status"), "ready"), "missing");
    unchangedRecord(script, () => clearNativeField(script, beatField(id, "status")), "missing");
  }
  assert.deepEqual(removeNativeHeading(script, "H"), WRITTEN);
  unchangedRecord(script, () => setNativeField(script, headingField("note"), "hidden"), "value");
  script.doc.destroy();
});

test("joined fields address one member and keep the reader's head, status and gallery projection", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
  const set = (id: string, field: string, value: unknown) => assert.deepEqual(setNativeField(script, beatField(id, field), value), WRITTEN);
  set("A", "status", "ready");
  set("A", "lengthSeconds", 10);
  set("B", "status", "shot");
  set("B", "lengthSeconds", 20);
  set("B", "imageRef", IMAGE);
  const combined = script.reader.row("A");
  assert.deepEqual(combined?.members, ["A", "B"]);
  assert.equal(combined?.fields.status, "shot");
  assert.equal(combined?.fields.lengthSeconds, 10);
  assert.deepEqual(combined?.fields.imageRef, IMAGE);
  assert.equal(script.reader.row("B"), null);
  assert.deepEqual(clearNativeField(script, beatField("B", "status")), WRITTEN);
  assert.equal(script.reader.row("A")?.fields.status, "ready");
  assert.deepEqual(unjoinNativeRow(script, "B"), WRITTEN);
  assert.equal(script.reader.row("B")?.fields.lengthSeconds, 20);
  assert.deepEqual(script.reader.row("B")?.fields.imageRef, IMAGE);
  script.doc.destroy();
});

test("body edits require the stored author and thread mutations refuse invalid or removed targets", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  for (const target of [COMMENT, REPLY]) {
    unchangedRecord(script, () => setNativeCommentBody(script, target, "Bob", "foreign"), "author");
    unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, "\ud800"), "value");
    unchangedRecord(script, () => resolveNativeComment(script, target, { ...RESOLUTION, at: "invalid" }), "value");
  }
  unchangedRecord(script, () => createNativeComment(script, { ...commentInput("bad"), rowId: "gone" }), "missing");
  unchangedRecord(script, () => createNativeReply(script, "thread", { ...replyInput("bad"), createdAt: "invalid" }), "value");
  assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
  assert.deepEqual(removeNativeComment(script, COMMENT), WRITTEN);
  unchangedRecord(script, () => createNativeReply(script, "thread", replyInput("late")), "missing");
  for (const target of [COMMENT, REPLY]) {
    unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, "late"), "missing");
    unchangedRecord(script, () => reopenNativeComment(script, target), "missing");
    unchangedRecord(script, () => removeNativeComment(script, target), "missing");
  }
  script.doc.destroy();
});

test("caller objects and nested arrays are read once by index, including inherited slots, without calling iterators", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const reads: string[] = [], read = <T>(key: string, value: T): T => { reads.push(key); return value; };
  class Links extends Array<unknown> {
    [Symbol.iterator](): ArrayIterator<unknown> { throw new Error("caller iterator"); }
    get 0(): unknown { return read("0", { get href() { return read("href", "https://example.test/video"); } }); }
  }
  const links = new Proxy(new Links(1), { get(target, key, receiver) {
    if (key === "length") reads.push("length");
    return Reflect.get(target, key, receiver) as unknown;
  } });
  const field = {
    get kind() { return read("kind", "beat" as const); },
    get id() { return read("beat", "A"); },
    get field() { return read("field", "imageLinks"); }
  };
  assert.deepEqual(setNativeField(script, field, links), WRITTEN);
  assert.deepEqual(reads.splice(0), ["kind", "beat", "field", "length", "0", "href"]);
  const shared = { get leaf() { return read("leaf", true); } };
  assert.deepEqual(setNativeField(script, beatField("A", "custom"), { left: shared, right: shared }), WRITTEN);
  assert.deepEqual(reads.splice(0), ["leaf"]);
  const reply = {
    get author() { return read("author", AUTHOR); },
    get body() { return read("body", "body"); }, get createdAt() { return read("createdAt", AT); }
  };
  const created = expectedMint(script, "rp");
  assert.deepEqual(createNativeReply(script, "thread", reply), { ...WRITTEN, created });
  assert.deepEqual(reads.splice(0), ["author", "body", "createdAt"]);
  const target = {
    get comment() { return read("comment", "thread"); },
    get reply() { return read("reply", created); }
  };
  assert.deepEqual(resolveNativeComment(script, target, {
    get by() { return read("by", "Bob"); }, get at() { return read("at", AT); }
  }), WRITTEN);
  assert.deepEqual(reads, ["comment", "reply", "by", "at"]);
  script.doc.destroy();
});

test("throwing accessors refuse and reentrant accessors run before the command's checks", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const fail = (): never => { throw new Error("accessor"); };
  unchangedRecord(script, () => setNativeField(script, beatField("A", "custom"), { get nested() { return fail(); } }), "value");
  unchangedRecord(script, () => createNativeComment(script, { ...commentInput("throw"), get quotedText() { return fail(); } }), "value");
  unchangedRecord(script, () => setNativeCommentBody(script, { get comment() { return fail(); } }, AUTHOR, "text"), "value");
  let afterInner: Uint8Array | undefined;
  const outcome = setNativeField(script, beatField("B", "custom"), { get nested() {
    assert.deepEqual(removeNativeRows(script, ["B"]), WRITTEN);
    afterInner = fullUpdate(script);
    return true;
  } });
  assert.deepEqual(outcome, { kind: "refused", reason: "missing" });
  assert.deepEqual(fullUpdate(script), afterInner);
  assert.deepEqual(setNativeCommentBody(script, {
    get comment() {
      assert.deepEqual(resolveNativeComment(script, COMMENT, RESOLUTION), WRITTEN);
      return COMMENT.comment;
    }
  }, AUTHOR, "after inner"), WRITTEN);
  assert.equal(script.reader.document().comments[0]?.resolved, true);
  assert.equal(script.reader.document().comments[0]?.body, "after inner");
  script.doc.destroy();
});

test("busy and closed, including closure by a later accessor or beforeTransaction, refuse unwritten", () => {
  const { scripts: [first, second, third] } = recordCopies([5, 6, 7]);
  assert.ok(first && second && third);
  first.doc.transact(() => {
    unchangedRecord(first, () => clearNativeField(first, beatField("A", "status")), "busy");
    unchangedRecord(first, () => createNativeReply(first, "thread", replyInput("busy")), "busy");
  });
  unchangedRecord(first, () => setNativeField(first, { ...beatField("", "status"), get field() { first.close(); return "status"; } }, "nonsense"), "closed");
  unchangedRecord(first, () => removeNativeComment(first, COMMENT), "closed");
  unchangedRecord(second, () => createNativeComment(second, {
    ...commentInput(""), get quotedText() { second.close(); return ""; }
  }), "closed");
  third.doc.once("beforeTransaction", () => third.close());
  unchangedRecord(third, () => setNativeCommentBody(third, COMMENT, AUTHOR, "late"), "closed");
  let transactions = 0;
  first.doc.on("beforeTransaction", () => { transactions++; });
  unchangedRecord(first, () => setNativeField(first, beatField("A", "status"), "ready"), "closed");
  assert.equal(transactions, 0);
  for (const script of [first, second, third]) script.doc.destroy();
});

test("record targeting rejects invalid kinds, nonplain targets and identities the core would rewrite", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const field = beatField("A", "note"), array = Object.assign([], field), callable = Object.assign(() => null, field);
  for (const invalid of [array, callable]) unchangedRecord(script, () => setNativeField(script, invalid, "value"), "value");
  const badKind = { ...beatField("A", "note"), kind: "other" } as unknown as typeof field;
  unchangedRecord(script, () => setNativeField(script, badKind, "value"), "missing");
  script.roots.comments.set(" thread ", new Y.Map());
  script.roots.replies.set(replyId("thread", " answer "), new Y.Map([["commentId", "thread"]]));
  unchangedRecord(script, () => removeNativeComment(script, { comment: " thread " }), "missing");
  unchangedRecord(script, () => removeNativeComment(script, { comment: "thread", reply: " answer " }), "missing");
  for (const placement of [{ rowId: " A " }, { anchorId: " anchor " }]) {
    unchangedRecord(script, () => createNativeComment(script, { ...commentInput("anchor"), ...placement }), "missing");
  }
  script.doc.destroy();
});

test("body commands keep only bodies that survive core reload unchanged", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const refused = [
    "a & b", "<b>bold</b>", "x<y", "<p>para</p>", "<script>alert(1)</script>",
    '<img src="bad" onerror="alert(1)">', '<a href="javascript:alert(1)">link</a>', "nul\u0000x"
  ];
  const kept = ["plain", "line\nbreak", "  spaced  ", "", "&amp;", "&lt; <strong>bold</strong>\nline"];
  try {
    for (const body of refused) {
      unchangedRecord(script, () => createNativeComment(script, commentInput("anchor", body)), "value");
      unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, replyInput("unused", body)), "value");
      for (const target of [COMMENT, REPLY]) unchangedRecord(script, () => setNativeCommentBody(script, target, AUTHOR, body), "value");
    }
    for (const body of kept) {
      const comment = expectedMint(script, "c");
      assert.deepEqual(createNativeComment(script, commentInput("anchor", body)), { ...WRITTEN, created: comment }, JSON.stringify(body));
      const reply = expectedMint(script, "rp");
      assert.deepEqual(createNativeReply(script, comment, replyInput("unused", body)), { ...WRITTEN, created: reply }, JSON.stringify(body));
      for (const target of [COMMENT, REPLY]) assert.deepEqual(setNativeCommentBody(script, target, AUTHOR, body), WRITTEN, JSON.stringify(body));
      const document = script.reader.document(), imported = convertedScript(migrateRows(structuredClone(document)), 20);
      try { assert.deepEqual(imported.reader.document(), document, JSON.stringify(body)); } finally { imported.doc.destroy(); }
    }
  } finally { script.doc.destroy(); }
});

test("new comments must name the first projected location of an existing inline anchor", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  try {
    assert.equal(script.reader.commentAnchor("thread"), null);
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 0, [{ text: "a", marks: { cmt: ["thread"] } }]), WRITTEN);
    const input = commentInput("thread");
    unchangedRecord(script, () => createNativeComment(script, { ...input, rowId: "B", field: "visualText" }), "anchor");
    assert.deepEqual(edit(script, { beat: "B", cell: "visual" }, 0, 0, [{ text: "b", marks: { cmt: ["thread"] } }]), WRITTEN);
    unchangedRecord(script, () => createNativeComment(script, { ...input, rowId: "B", field: "visualText" }), "anchor");
    unchangedRecord(script, () => createNativeComment(script, { ...input, field: "visualText" }), "anchor");
    const created = expectedMint(script, "c");
    assert.deepEqual(createNativeComment(script, input), { ...WRITTEN, created });
    const document = script.reader.document(), imported = convertedScript(migrateRows(structuredClone(document)), 20);
    try {
      assert.deepEqual(imported.reader.document(), document);
      assert.deepEqual(imported.reader.commentAnchor("thread"), { rowId: "A", field: "audioText" });
    } finally { imported.doc.destroy(); }
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 1, []), WRITTEN);
    assert.deepEqual(script.reader.commentAnchor("thread"), { rowId: "B", field: "visualText" });
  } finally { script.doc.destroy(); }
});

test("invalid field names, standalone absent clears and nonfinite numbers are checked independently", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  for (const value of [NaN, Infinity]) unchangedRecord(script, () => setNativeField(script, beatField("A", "customNumber"), value), "value");
  unchangedRecord(script, () => setNativeField(script, beatField("A", "payload"), { ["\ud800"]: true }), "value");
  unchangedRecord(script, () => setNativeField(script, beatField("A", ""), "value"), "value");
  unchangedRecord(script, () => setNativeField(script, beatField("A", "\ud800"), "value"), "value");
  unchangedRecord(script, () => clearNativeField(script, beatField("A", "lengthSeconds")));
  for (const value of ["text", []]) checkRecordStep(script, beatStep("extra", value));
  unchangedRecord(script, () => setNativeField(script, beatField("A", "imageLinks"), [{
    name: "clip.mp4", location: { kind: "bundled", name: "clip.mp4" }
  }]), "value");
  script.doc.destroy();
});

test("a noncanonical target id refuses even when its record, visual and boundary exist", () => {
  const source = migrateRows({ rows: [{ id: "A", audioText: "a", visualText: "" }] });
  const row = source.rows[0];
  assert.ok(row);
  row.id = "A!";
  const script = convertedScript(source);
  assert.equal(script.reader.row("A!")?.audioText, "a");
  unchangedRecord(script, () => setNativeField(script, beatField("A!", "note"), "value"), "missing");
  script.doc.destroy();
});

test("thread arguments refuse nonplain inputs and values normalized by the core", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const input = commentInput("anchor");
  for (const invalid of [
    { ...input, author: " Alice " }, { ...input, quotedText: "\ud800" }, { ...input, quotedText: "quote\u0007" },
    { ...input, field: "status" as typeof input.field }
  ]) unchangedRecord(script, () => createNativeComment(script, invalid), "value");
  unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, Object.assign([], replyInput("unused"))), "value");
  unchangedRecord(script, () => removeNativeComment(script, Object.assign([], COMMENT)), "value");
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, Object.assign([], RESOLUTION)), "value");
  for (const by of ["", "A".repeat(81)]) unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { by, at: AT }), "value");
  let read = 0;
  unchangedRecord(script, () => createComment(script, { ...input, get body(): string { throw new Error("accessor"); } }, {
    get sanitize() { read++; return BODY_PORTS.sanitize; }
  }), "value");
  assert.equal(read, 1);
  const kept = createNativeComment(script, { ...input, quotedText: "if a<b and c>d" });
  assert.equal(kept.kind, "written");
  assert.equal(script.reader.document().comments.find(comment => kept.kind === "written" && comment.id === kept.created)?.quotedText, "if a<b and c>d");
  script.doc.destroy();
});

test("the core gallery rules refuse excess links, duplicate pictures and legacy visualImage writes", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const links = Array.from({ length: 21 }, (_, index) => ({ href: "https://example.test/" + index }));
  unchangedRecord(script, () => setNativeField(script, beatField("A", "imageLinks"), links), "value");
  assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
  unchangedRecord(script, () => setNativeField(script, beatField("A", "moreImages"), [{ imageRef: IMAGE }, { imageRef: IMAGE }]), "value");
  unchangedRecord(script, () => setNativeField(script, beatField("A", "visualImage"), 42), "value");
  unchangedRecord(script, () => clearNativeField(script, beatField("A", "visualImage")), "value");
  script.doc.destroy();
});

test("shared gallery writes can reduce a stored link overage and refuse increasing it again", () => {
  const links = Array.from({ length: 22 }, (_, index) => ({ href: "https://example.test/" + index }));
  const source = migrateRows({ rows: [{ id: "A", audioText: "A", imageRef: IMAGE, imageLinks: links }] });
  const script = convertedScript(source);
  try {
    assert.deepEqual(script.reader.row("A")?.fields.imageLinks, links);
    const target = { kind: "gallery", id: "A" } as const;
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE, imageLinks: links.slice(0, 21) }), WRITTEN);
    unchangedRecord(script, () => setNativeField(script, target, { imageRef: IMAGE, imageLinks: links }), "value");
    assert.deepEqual(script.reader.row("A")?.fields.imageLinks, links.slice(0, 21));
  } finally {
    script.doc.destroy();
  }
});

test("shared gallery writes refuse a new picture when the beat has 20 links", () => {
  const links = Array.from({ length: 20 }, (_, index) => ({ href: "https://example.test/" + index }));
  const source = migrateRows({ rows: [{ id: "A", audioText: "A", imageLinks: links }] });
  const script = convertedScript(source);
  const target = { kind: "gallery", id: "A" } as const;
  try {
    unchangedRecord(script, () => setNativeField(script, beatField("A", "imageRef"), IMAGE), "value");
    unchangedRecord(script, () => setNativeField(script, target, { imageRef: IMAGE, imageLinks: links }), "value");
    assert.deepEqual(setNativeField(script, target, { imageRef: null, imageLinks: links.slice(0, 19) }), WRITTEN);
    assert.deepEqual(setNativeField(script, target, { imageRef: IMAGE, imageLinks: links.slice(0, 19) }), WRITTEN);
  } finally {
    script.doc.destroy();
  }
});

test("a gallery write replaces malformed stored values with a valid gallery", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const record = script.roots.beats.get("A");
  assert.ok(record);
  for (const raw of ["{bad", "[]", "null", '{"imageRef":null,"unknown":1}', '{"imageRef":17}', '{"imageName":"Orphan"}']) {
    record.set("gallery", raw);
    assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
    assert.deepEqual(JSON.parse(String(record.get("gallery"))), { imageRef: IMAGE });
    assert.deepEqual(script.reader.row("A")?.fields.imageRef, IMAGE);
    assert.equal(script.reader.problems().some(problem => problem.where === "beats/A/gallery"), false);
  }
  script.doc.destroy();
});

test("conversion and commands encode the same gallery, and undo and redo restore its exact strings", () => {
  const primary = { mime: IMAGE.mime, height: IMAGE.height, sha256: IMAGE.sha256, width: IMAGE.width };
  const secondary = { ...primary, sha256: "b".repeat(64) };
  const imported = convertedScript(migrateRows({ schema: 2, rows: [{
    id: "A", imageName: "Frame", moreImages: [{ name: "Other", imageRef: secondary }], imageRef: primary
  }] }));
  const { scripts: [writer] } = recordCopies([5]);
  assert.ok(writer);
  const gallery = () => writer.roots.beats.get("A")?.get("gallery");
  const undo = recordUndo(writer);
  for (const [field, value] of [["imageRef", primary], ["moreImages", [{ name: "Other", imageRef: secondary }]], ["imageName", "Frame"]] as const) {
    const before = gallery();
    assert.deepEqual(setNativeField(writer, beatField("A", field), value), WRITTEN);
    const after = gallery();
    assert.ok(undo.undo());
    assert.equal(gallery(), before);
    assert.ok(undo.redo());
    assert.equal(gallery(), after);
  }
  assert.equal(gallery(), imported.roots.beats.get("A")?.get("gallery"));
  for (const script of [writer, imported]) script.doc.destroy();
});

test("a joined beat projects a non-poster link onto its cover and keeps a video in its own slot", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const links = beatField("B", "imageLinks"), link = { href: "https://example.test/video" };
  assert.deepEqual(setNativeField(script, beatField("A", "imageRef"), IMAGE), WRITTEN);
  assert.deepEqual(joinNativeRow(script, "B", "A", " "), WRITTEN);
  assert.deepEqual(setNativeField(script, links, [link]), WRITTEN);
  const withLink = script.reader.document();
  assert.deepEqual(withLink.rows[0]?.imageLinks, [link]);
  assert.equal(withLink.rows[0]?.moreImages, undefined);
  assert.deepEqual(migrateRows(structuredClone(withLink)).rows[0], withLink.rows[0]);
  assert.deepEqual(setNativeField(script, links, [{ ...link, poster: true }]), WRITTEN);
  const document = script.reader.document();
  assert.deepEqual(document.rows[0]?.moreImages, [{ links: [{ ...link, poster: true }] }]);
  assert.deepEqual(migrateRows(structuredClone(document)).rows[0], document.rows[0]);
  script.doc.destroy();
});

test("the depth and expanded size bounds refuse plain file values before encoding", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  let deep: unknown = "leaf", wide: unknown = "leaf";
  for (let index = 0; index < 4800; index++) deep = [deep];
  for (let index = 0; index < 24; index++) wide = [wide, wide];
  unchangedRecord(script, () => setNativeField(script, beatField("A", "note"), deep), "value");
  unchangedRecord(script, () => setNativeField(script, beatField("A", "note"), wide), "value");
  script.doc.destroy();
});

test("copying a second argument still runs its accessors when the first throws", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const fail = (): never => { throw new Error("accessor"); }, reads: string[] = [];
  unchangedRecord(script, () => resolveNativeComment(script, { get comment() { return fail(); } }, {
    get by() { reads.push("by"); return "Bob"; },
    get at() { reads.push("at"); return AT; }
  }), "value");
  unchangedRecord(script, () => setNativeField(script, { ...headingField("note"), get field() { return fail(); } }, {
    get nested() { reads.push("nested"); return true; }
  }), "value");
  assert.deepEqual(reads, ["by", "at", "nested"]);
  script.doc.destroy();
});

test("creation refuses invalid input, noncanonical stamps, title placement and corrupt sibling ranks", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const input = commentInput("anchor");
  unchangedRecord(script, () => createNativeComment(script, { ...input, body: "\ud800" }), "value");
  unchangedRecord(script, () => createNativeComment(script, { ...input, createdAt: "12" }), "value");
  unchangedRecord(script, () => createNativeReply(script, COMMENT.comment, { ...replyInput("unused"), createdAt: "12" }), "value");
  unchangedRecord(script, () => resolveNativeComment(script, COMMENT, { ...RESOLUTION, at: "12" }), "value");
  unchangedRecord(script, () => createNativeComment(script, { ...input, field: "title" }), "missing");
  const title = { ...input, field: "title" as const, rowId: null, anchorId: null };
  const created = expectedMint(script, "c");
  assert.deepEqual(createNativeComment(script, title), { ...WRITTEN, created });
  script.roots.meta.delete("title");
  unchangedRecord(script, () => createNativeComment(script, title), "missing");
  script.roots.comments.get(COMMENT.comment)?.set("rank", "0");
  unchangedRecord(script, () => createNativeComment(script, input), "stored");
  script.doc.destroy();
});

test("malformed stored extras and removed or mismatched reply records refuse", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const record = script.roots.beats.get("A");
  assert.ok(record);
  record.set(fileKey("note"), "{bad");
  unchangedRecord(script, () => setNativeField(script, beatField("A", "note"), "value"), "stored");
  unchangedRecord(script, () => clearNativeField(script, beatField("A", "note")), "stored");
  record.delete(fileKey("note"));
  record.set(fileKey("note"), undefined);
  unchangedRecord(script, () => setNativeField(script, beatField("A", "note"), "value"), "stored");
  record.delete(fileKey("note"));
  record.set("gallery", "{bad");
  assert.deepEqual(setNativeField(script, beatField("A", "note"), "value"), WRITTEN);
  assert.equal(script.reader.row("A")?.fields.note, "value");
  assert.equal(record.get("gallery"), "{bad");
  const reply = script.roots.replies.get(replyId(REPLY.comment, REPLY.reply));
  assert.ok(reply);
  reply.set("commentId", "different-parent");
  unchangedRecord(script, () => removeNativeComment(script, REPLY), "missing");
  reply.set("commentId", COMMENT.comment);
  assert.deepEqual(removeNativeComment(script, REPLY), WRITTEN);
  unchangedRecord(script, () => setNativeCommentBody(script, REPLY, AUTHOR, "hidden"), "missing");
  script.doc.destroy();
});

test("closing only the reader at transaction entry refuses an unwritten record command", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  script.doc.once("beforeTransaction", () => script.reader.close());
  unchangedRecord(script, () => setNativeField(script, beatField("A", "note"), "value"), "closed");
  assert.equal(script.closed(), false);
  script.doc.destroy();
});

test("clearing a missing field on a beat with no gallery leaves even the gallery key absent", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  const record = script.roots.beats.get("A");
  assert.ok(record);
  record.delete("gallery");
  unchangedRecord(script, () => clearNativeField(script, beatField("A", "imageName")));
  assert.equal(record.has("gallery"), false);
  script.doc.destroy();
});

test("ending each command's undo group keeps extra field set and clear independently undoable", () => {
  const { scripts: [writer, peer], net } = recordCopies();
  assert.ok(writer && peer);
  const history = recordUndo(writer), target = beatField("A", "lens");
  assert.deepEqual(setNativeField(writer, target, "wide"), WRITTEN);
  unchangedRecord(writer, () => setNativeField(writer, target, "wide"));
  unchangedRecord(writer, () => setNativeField(writer, target, undefined), "value");
  assert.deepEqual(setNativeField(peer, beatField("A", "note"), "peer"), WRITTEN);
  net.settle();
  assert.deepEqual(clearNativeField(writer, target), WRITTEN);
  unchangedRecord(writer, () => clearNativeField(writer, target));
  const check = (lens: string | undefined) => {
    net.settle();
    for (const script of [writer, peer]) {
      const fields = script.reader.row("A")?.fields;
      assert.equal(fields?.lens, lens);
      assert.equal(fields?.note, "peer");
    }
  };
  check(undefined);
  assert.ok(history.undo());
  check("wide");
  assert.ok(history.undo());
  check(undefined);
  assert.equal(history.undo(), null);
  assert.ok(history.redo());
  check("wide");
  assert.ok(history.redo());
  check(undefined);
  assert.equal(history.redo(), null);
  for (const script of [writer, peer]) script.doc.destroy();
});

test("a minted ID already held by a flagged record refuses for both comments and replies", () => {
  const { scripts: [writer, peer], net } = recordCopies();
  assert.ok(writer && peer);
  peer.roots.comments.set(expectedMint(writer, "c"), new Y.Map([["removed", true]]));
  peer.roots.replies.set(replyId(COMMENT.comment, expectedMint(writer, "rp")), new Y.Map([["removed", true]]));
  net.settle();
  unchangedRecord(writer, () => createNativeComment(writer, commentInput("anchor")), "taken");
  unchangedRecord(writer, () => createNativeReply(writer, COMMENT.comment, replyInput("unused")), "taken");
  for (const script of [writer, peer]) script.doc.destroy();
});

test("a record, visual or order entry lost during beforeTransaction refuses a warm target", () => {
  for (const missing of ["record", "visual", "order"]) {
    const { scripts: [writer, peer] } = recordCopies();
    assert.ok(writer && peer);
    assert.ok(writer.reader.row("B"));
    if (missing === "record") (peer.roots.beats as Y.Map<unknown>).set("B", new Y.Text());
    if (missing === "visual") peer.roots.visuals.delete("B");
    if (missing === "order") peer.roots.order.delete(0);
    const update = fullUpdate(peer);
    writer.doc.once("beforeTransaction", () => Y.applyUpdate(writer.doc, update, "remote"));
    assert.deepEqual(setNativeField(writer, beatField("B", "status"), "ready"), { kind: "refused", reason: "missing" }, missing);
    assert.deepEqual(fullUpdate(writer), update, missing);
    for (const script of [writer, peer]) script.doc.destroy();
  }
});

test("as built: an actor whose name equals the stored author can change the whole body", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  assert.deepEqual(setNativeCommentBody(script, COMMENT, "Alice", "same name"), WRITTEN);
  assert.equal(script.reader.document().comments[0]?.body, "same name");
  script.doc.destroy();
});

test("a peer removal arriving in beforeTransaction leaves the stale field command with no write", () => {
  const { scripts: [writer, remover] } = recordCopies();
  assert.ok(writer && remover);
  assert.equal(writer.reader.row("B")?.audioText, "bravo");
  assert.deepEqual(removeNativeRows(remover, ["B"]), WRITTEN);
  const removal = fullUpdate(remover);
  writer.doc.once("beforeTransaction", () => Y.applyUpdate(writer.doc, removal, "remote"));
  assert.deepEqual(setNativeField(writer, beatField("B", "status"), "shot"), { kind: "refused", reason: "missing" });
  assert.deepEqual(fullUpdate(writer), removal);
  assert.equal(writer.reader.row("B"), null);
  for (const script of [writer, remover]) script.doc.destroy();
});

test("gallery validation sees a peer's image clear that arrives at transaction entry", () => {
  const { scripts: [writer, peer], net } = recordCopies();
  assert.ok(writer && peer);
  const image = beatField("A", "imageRef"), name = beatField("A", "imageName");
  assert.deepEqual(setNativeField(writer, image, IMAGE), WRITTEN);
  net.settle();
  assert.deepEqual(writer.reader.row("A")?.fields.imageRef, IMAGE);
  assert.deepEqual(clearNativeField(peer, image), WRITTEN);
  const cleared = fullUpdate(peer);
  writer.doc.once("beforeTransaction", () => Y.applyUpdate(writer.doc, cleared, "remote"));
  assert.deepEqual(setNativeField(writer, name, "Frame"), { kind: "refused", reason: "value" });
  assert.deepEqual(fullUpdate(writer), cleared);
  assert.equal(writer.reader.row("A")?.fields.imageName, undefined);
  for (const script of [writer, peer]) script.doc.destroy();
});

test("removing a comment hides its inline mark in projections and keeps the original anchor", () => {
  const { scripts: [script] } = recordCopies([5]);
  assert.ok(script);
  try {
    assert.deepEqual(edit(script, { beat: "A", cell: "narration" }, 0, 5, [{ text: "alpha", marks: { cmt: ["thread"] } }]), WRITTEN);
    assert.deepEqual(edit(script, { beat: "B", cell: "visual" }, 0, 0, [{ text: "note", marks: { cmt: ["vis-anchor"] } }]), WRITTEN);
    const second = expectedMint(script, "c");
    assert.deepEqual(createNativeComment(script, { ...commentInput("vis-anchor", "kept"), rowId: "B", field: "visualText" }), { ...WRITTEN, created: second });
    assert.deepEqual(removeNativeComment(script, COMMENT), WRITTEN);
    const withSibling = script.reader.document();
    assert.deepEqual(withSibling.comments.map(comment => comment.id), [second]);
    assert.equal(withSibling.rows[0]?.audioText, "alpha");
    assert.deepEqual(script.reader.commentAnchor("thread"), { rowId: "A", field: "audioText" });
    assert.equal(withSibling.rows[1]?.visualText, '<span class="cmt-anchor" data-cmt="vis-anchor">note</span>');
    const reloadedWithSibling = migrateRows(structuredClone(withSibling));
    assert.deepEqual(reloadedWithSibling, withSibling);
    assert.equal(reloadedWithSibling.rows[0]?.audioText, "alpha");

    assert.deepEqual(removeNativeComment(script, { comment: second }), WRITTEN);
    const withoutComments = script.reader.document();
    assert.deepEqual(withoutComments.comments, []);
    assert.equal(withoutComments.rows[0]?.audioText, "alpha");
    assert.equal(withoutComments.rows[1]?.visualText, "note");
    assert.deepEqual(script.reader.commentAnchor("vis-anchor"), { rowId: "B", field: "visualText" });
    const reloadedEmpty = migrateRows(structuredClone(withoutComments));
    assert.deepEqual(reloadedEmpty, withoutComments);
    const reimported = convertedScript(reloadedEmpty, 20);
    try {
      assert.deepEqual(reimported.reader.document(), withoutComments);
    } finally { reimported.doc.destroy(); }
  } finally { script.doc.destroy(); }
});

test("shared gallery writes never send a directory in a display name", () => {
  const { scripts: [script] } = recordCopies([7]);
  assert.ok(script);
  try {
    const gallery = {
      imageRef: IMAGE, imageName: "C:/private/cover.jpg",
      imageLinks: [{ name: "../private/brief.pdf", size: 12 }],
      moreImages: [{ links: [{ name: "file:///private/movie.mp4", poster: true }] }]
    };
    assert.deepEqual(setNativeField(script, { kind: "gallery", id: "A" }, gallery), WRITTEN);
    assert.doesNotMatch(new TextDecoder().decode(Y.encodeStateAsUpdate(script.doc)), /private/);
    assert.equal(script.reader.row("A")?.fields.imageName, "cover.jpg");
    assert.equal(gallery.imageName, "C:/private/cover.jpg");
  } finally { script.close(); }
});
