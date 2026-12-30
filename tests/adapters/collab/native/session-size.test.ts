import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { renameNativeHeading } from "../../../../src/adapters/collab/native/heading-commands.ts";
import { setNativeMeta } from "../../../../src/adapters/collab/native/meta-commands.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { NativeScriptReader } from "../../../../src/adapters/collab/native/reader.ts";
import { readHistoryCut } from "../../../../src/adapters/collab/native/history-reader.ts";
import { openNativeScript } from "../../../../src/adapters/collab/native/script.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { NativeSessionOptions, NativeSessionSource } from "../../../../src/adapters/collab/native/editing-session.ts";
import { replaceNativeText } from "../../../../src/adapters/collab/native/text-commands.ts";
import { createRichText } from "../../../../src/adapters/richtext/richtext.ts";
import type { Run } from "../../../../src/core/text/runs.ts";
import { convertedScript, sharedState } from "./helpers.ts";
import { beatField, commentInput } from "./record-harness.ts";
import { structureScript } from "./structure-harness.ts";
import type { Section } from "./structure-harness.ts";

type Session = ReturnType<typeof openNativeSession>;
type Options = Partial<NativeSessionOptions>;

const ids = { id: (prefix: string) => prefix + "-test", docId: () => "test" };
const images = { known: () => null, fromDataUrl: () => null };
const { sanitize } = createRichText({ DOMParser, images, ids });

function open(source: NativeSessionSource, options: Options = {}): Session {
  return openNativeSession(source, { actor: "Alice", sanitize, ...options });
}

function fromRows(rows: Readonly<Record<string, string>>, sections: readonly Section[] = []): Session {
  return open({ kind: "state", state: sharedState(structureScript(rows, {}, sections)) });
}

function older(rows: Readonly<Record<string, string>>, sections: readonly Section[] = []): Session {
  const { doc } = convertedScript(structureScript(rows, {}, sections));
  try { return fromState(Y.encodeStateAsUpdate(doc)); } finally { doc.destroy(); }
}

function fromState(state: Uint8Array, options: Options = {}): Session {
  return open({ kind: "state", state }, options);
}

function anchor(session: Session, from: number, to = from, beat = "A", cell: "narration" | "name" = "narration") {
  const result = session.commands.anchorText({ beat, cell }, from, to);
  assert(result.kind === "anchored", JSON.stringify(result));
  return result.range;
}

function bytes(session: Session): Uint8Array {
  return Y.encodeStateAsUpdate(session.ydoc);
}

function assertUnwritten(session: Session, run: () => unknown, expected: unknown, transactionAllowed = false): void {
  const before = bytes(session);
  let transactions = 0;
  const count = () => { transactions++; };
  session.ydoc.on("beforeTransaction", count);
  try {
    assert.deepEqual(run(), expected);
  } finally {
    session.ydoc.off("beforeTransaction", count);
  }
  if (!transactionAllowed) assert.equal(transactions, 0);
  assert.deepEqual(bytes(session), before);
}

test("ordinary sessions allow edits beyond 15 MB including after reopening", t => {
  const seed = fromRows({ A: "alpha" });
  t.after(seed.close);
  seed.ydoc.getMap("fixture").set("payload", new Uint8Array(16_000_000));
  assert.equal(seed.commands.typeText(anchor(seed, 5), "!", {}).kind, "written");
  const reopened = fromState(bytes(seed));
  t.after(reopened.close);
  assert.equal(reopened.commands.typeText(anchor(reopened, 6), "?", {}).kind, "written");
});

test("a replace run length getter can only reenter as busy", t => {
  const session = older({ A: "alpha" });
  t.after(session.close);
  const range = anchor(session, 0, 1);
  const direct = openNativeScript(session.ydoc);
  t.after(direct.close);
  let inner: unknown, throughDirect: unknown;
  const runs = new Proxy([{ text: "x", marks: {} }], {
    get(target, property, receiver): unknown {
      if (property === "length") {
        inner = session.commands.setMeta({ field: "wordsPerMinute", value: 200 });
        throughDirect = setNativeMeta(direct, { field: "targetSeconds", value: 60 });
      }
      return Reflect.get(target, property, receiver);
    }
  });
  assert.equal(session.commands.replaceText(range, runs).kind, "written");
  assert.deepEqual(inner, { kind: "refused", reason: "busy" });
  assert.deepEqual(throughDirect, { kind: "refused", reason: "busy" });
  assert.equal(session.document().rows[0]?.audioText, "xlpha");
  assert.equal(session.document().targetSeconds, undefined);
  assert.equal(session.document().wordsPerMinute, 150);
});

test("direct replace and rename hold the document guard while copying their arguments", t => {
  const session = older({ A: "alpha" }, [{ id: "H1", name: "Scene", before: "A" }]);
  const caret = anchor(session, 0);
  const name = anchor(session, 0, 1, "H1", "name");
  const direct = openNativeScript(session.ydoc), another = openNativeScript(session.ydoc);
  t.after(() => { another.close(); direct.close(); session.close(); });
  const nested: unknown[] = [], order: string[] = [];
  const reenter = () => {
    order.push("getter");
    nested.push(setNativeMeta(another, { field: "targetSeconds", value: 60 }));
  };
  session.ydoc.on("beforeTransaction", () => { order.push("transaction"); });
  const runs = new Proxy([{ text: "", marks: {} }], {
    get(target, property, receiver): unknown {
      if (property === "length") reenter();
      return Reflect.get(target, property, receiver);
    }
  });
  assertUnwritten(session, () => replaceNativeText(direct, caret, runs), { kind: "unchanged" }, true);
  assertUnwritten(session, () => renameNativeHeading(direct, {
    ...name, get target() { reenter(); return name.target; }
  }, "S"), { kind: "unchanged" }, true);
  assert.equal(order[0], "getter");
  assert(nested.length >= 2);
  for (const result of nested) assert.deepEqual(result, { kind: "refused", reason: "busy" });
});

test("non-iterable replacement input throws without changing encoded state", t => {
  const session = fromRows({ A: "alpha" });
  const nonIterable = { 0: { text: "x", marks: {} }, length: 1 } as unknown as readonly Run[];
  t.after(session.close);
  const before = bytes(session);
  assert.throws(() => session.commands.replaceText(anchor(session, 0), nonIterable), TypeError);
  assert.deepEqual(bytes(session), before);
});

test("a removed shared thread has no inline mark in live or reopened rows", t => {
  const session = fromRows({ A: "alpha" });
  t.after(() => session.close());
  const input = commentInput("a1");
  const created = session.commands.createComment({ ...input, range: anchor(session, 0, 2) });
  assert.equal(created.kind, "written");
  if (created.kind !== "written") throw new Error("Expected a comment");
  assert.match(session.document().rows[0]?.audioText ?? "", /cmt-anchor/);
  assert.equal(session.commands.removeComment({ comment: created.created }).kind, "written");
  assert.equal(session.document().comments.length, 0);
  assert.equal(session.document().rows[0]?.audioText, "alpha");
  const reopened = fromState(bytes(session));
  t.after(() => reopened.close());
  assert.equal(reopened.document().rows[0]?.audioText, "alpha");
});

test("deleted comment marks stay hidden in Offline Review and history for a joined beat", t => {
  const session = fromRows({ A: "alpha", B: "beta" });
  t.after(() => session.close());
  const created = session.commands.createComment({
    ...commentInput("b1"), rowId: "B", quotedText: "beta", range: anchor(session, 0, 4, "B")
  });
  assert(created.kind === "written");
  assert.equal(session.commands.joinRow("B", "A", " ").kind, "written");
  assert.equal(session.commands.removeComment({ comment: created.created }).kind, "written");
  const doc = new Y.Doc();
  t.after(() => doc.destroy());
  Y.applyUpdate(doc, bytes(session));
  readHistoryCut(doc, reader => {
    for (const beat of [reader.noticeBeat("A"), reader.historyBeat("A")]) {
      assert(beat);
      assert.equal(beat.narration.map(run => run.text).join(""), "alpha beta");
      assert.ok(beat.narration.every(run => !run.marks.cmt?.length));
    }
  });
});

test("removals, zero-text runs, undo, redo and export work", t => {
  const seed = fromRows({ A: "alpha", B: "beta", C: "gamma" }, [{ id: "H1", name: "Scene 1", before: "A" }]);
  assert.equal(seed.commands.setField(beatField("A", "lengthSeconds"), 12).kind, "written");
  const comment = seed.commands.createComment(commentInput("a1"));
  assert(comment.kind === "written");
  const fresh = fromState(bytes(seed)), state = bytes(fresh);
  const session = fromState(state);
  t.after(() => { seed.close(); fresh.close(); session.close(); });
  const c = session.commands;
  const caret = anchor(session, 0);
  assert.equal(session.document().rows.length, 3);
  assert.deepEqual(session.encodeState(), state);
  assertUnwritten(session, () => c.replaceText(caret, []), { kind: "unchanged" }, true);
  assert.equal(c.deleteText(anchor(session, 0, 1)).kind, "written");
  assert.equal(c.typeText(anchor(session, 0, 1), "", {}).kind, "written");
  assert.equal(c.replaceText(anchor(session, 0, 1), [{ text: "", marks: {} }]).kind, "written");
  assert.equal(c.renameHeading(anchor(session, 0, 2, "H1", "name"), "").kind, "written");
  assert.equal(c.clearField(beatField("A", "lengthSeconds")).kind, "written");
  assert.equal(c.removeComment({ comment: comment.created }).kind, "written");
  assert.equal(c.removeHeading("H1").kind, "written");
  assert.equal(c.removeRows(["C"]).kind, "written");
  const after = session.document();
  assert.deepEqual(after.rows.map(row => row.id), ["A", "B"]);
  assert.equal(after.rows[0]?.audioText, "ha");
  assert.equal(after.rows[0]?.lengthSeconds, undefined);
  assert.equal(after.comments.length, 0);
  assert.deepEqual(after.sections ?? [], []);
  assert.equal(c.undo().kind, "written");
  assert.deepEqual(session.document().rows.map(row => row.id), ["A", "B", "C"]);
  assert.equal(c.redo().kind, "written");
  assert.deepEqual(session.document().rows.map(row => row.id), ["A", "B"]);
});

test("busy, queued callback errors and both closed states refuse writes", async t => {
  const seed = older({ A: "alpha" }), state = bytes(seed);
  const session = fromState(state);
  t.after(() => { seed.close(); session.close(); });
  const setting = { field: "targetSeconds", value: 60 } as const;
  const run = () => session.commands.setMeta(setting);
  session.ydoc.transact(() => assertUnwritten(session, run, { kind: "refused", reason: "busy" }));
  await Promise.resolve();
  const failure = new Error("schedule failed");
  const schedule = t.mock.method(globalThis, "queueMicrotask", () => { throw failure; });
  assert.equal(session.commands.deleteText(anchor(session, 0, 1)).kind, "written");
  schedule.mock.restore();
  const before = bytes(session);
  assert.throws(run, failure);
  assert.deepEqual(bytes(session), before);
  const caret = anchor(session, 0);
  session.close();
  assertUnwritten(session, run, { kind: "refused", reason: "closed" });
  assertUnwritten(session, () => session.commands.typeText(caret, "x", { i: true }),
    { kind: "recovery", reason: "closed", runs: [{ text: "x", marks: { i: true } }] });
  await Promise.resolve();

  const destroyed = fromState(state);
  t.after(destroyed.close);
  destroyed.ydoc.destroy();
  const openReader = t.mock.method(NativeScriptReader.prototype, "isClosed", () => false);
  assertUnwritten(destroyed, () => destroyed.commands.setMeta(setting), { kind: "refused", reason: "closed" });
  openReader.mock.restore();
  const closeReader = t.mock.method(NativeScriptReader.prototype, "isClosed", () => true);
  const readerClosed = fromState(state);
  t.after(readerClosed.close);
  assertUnwritten(readerClosed, () => readerClosed.commands.setMeta(setting), { kind: "refused", reason: "closed" });
  closeReader.mock.restore();
});

test("merged copies retain both edits", t => {
  const seed = fromRows({ A: "a", B: "b" }), state = bytes(seed);
  const a = fromState(state), b = fromState(state);
  t.after(() => { seed.close(); a.close(); b.close(); });
  assert.equal(a.commands.typeText(anchor(a, 1), "x".repeat(700), {}).kind, "written");
  assert.equal(b.commands.typeText(anchor(b, 1, 1, "B"), "y".repeat(700), {}).kind, "written");
  const aState = bytes(a), bState = bytes(b);
  Y.applyUpdate(a.ydoc, bState);
  Y.applyUpdate(b.ydoc, aState);
  assert.deepEqual(a.document(), b.document());
  assert.deepEqual(bytes(a), bytes(b));
  assert.equal(a.document().rows[0]?.audioText, "a" + "x".repeat(700));
  assert.equal(a.document().rows[1]?.audioText, "b" + "y".repeat(700));
});

test("the peer ingress path waits while held, then applies the update outside Undo", async t => {
  const seed = fromRows({ A: "a" }), state = bytes(seed);
  const reader = fromState(state);
  const writer = fromState(state);
  t.after(() => { seed.close(); reader.close(); writer.close(); });
  assert.equal(writer.commands.typeText(anchor(writer, 1), "y".repeat(600), {}).kind, "written");
  const release = reader.holdIngress();
  assertUnwritten(reader, () => applyNativePeerUpdate(reader, bytes(writer)), false);
  release();
  assert.equal(applyNativePeerUpdate(reader, bytes(writer)), true);
  await Promise.resolve();
  assert.deepEqual(bytes(reader), bytes(writer));
  assert.equal(reader.document().rows[0]?.audioText, "a" + "y".repeat(600));
  assertUnwritten(reader, reader.commands.undo, { kind: "unchanged" }, true);
});

test("changed events run outside transactions, coalesce writes and follow a reentrant write", async t => {
  const session = fromRows({ A: "a" });
  t.after(session.close);
  const events: string[] = [];
  const tasks: (() => void)[] = [];
  const queued = t.mock.method(globalThis, "queueMicrotask", (callback: () => void) => { tasks.push(callback); });
  session.subscribe(change => {
    if (change.kind === "changed") {
      events.push("changed");
      if (events.length === 1) session.commands.typeText(anchor(session, 1), "x".repeat(500), {});
    }
  });
  assert.equal(session.commands.typeText(anchor(session, 1), "y".repeat(120), {}).kind, "written");
  session.ydoc.getMap("probe").set("another update", true);
  assert.deepEqual(events, []);
  assert.equal(tasks.length, 1);
  tasks.shift()?.();
  assert.deepEqual(events, ["changed"]);
  tasks.shift()?.();
  assert.deepEqual(events, ["changed", "changed"]);
  assert.equal(tasks.length, 0);
  session.ydoc.getMap("probe").set("write", true);
  tasks.shift()?.();
  assert.deepEqual(events, ["changed", "changed", "changed"]);
  queued.mock.restore();
  await Promise.resolve();
});

test("large deletions keep the words for history in the removing copy, a peer and its reopen", t => {
  const seed = fromRows({ A: "a", B: "b" }), state = bytes(seed);
  const writer = fromState(state), reader = fromState(state);
  t.after(() => { seed.close(); writer.close(); reader.close(); });
  assert.equal(writer.commands.typeText(anchor(writer, 1), "x".repeat(600), {}).kind, "written");
  assert.equal(writer.commands.typeText(anchor(writer, 1, 1, "B"), "y".repeat(600), {}).kind, "written");
  Y.applyUpdate(reader.ydoc, bytes(writer));
  const before = Y.snapshot(writer.ydoc);
  const original = writer.document(), typed = bytes(writer).byteLength;

  assert.equal(writer.commands.deleteText(anchor(writer, 1, 601)).kind, "written");
  Y.applyUpdate(reader.ydoc, bytes(writer));
  assert.equal(writer.commands.deleteText(anchor(writer, 1, 601, "B")).kind, "written");
  Y.applyUpdate(reader.ydoc, bytes(writer));
  assert(bytes(writer).byteLength >= typed);
  const reopened = fromState(bytes(writer));
  t.after(reopened.close);
  assert.equal(bytes(reopened).byteLength, bytes(reader).byteLength);
  assert.deepEqual(reopened.document(), writer.document());
  assert.deepEqual(reopened.document(), reader.document());
  const cut = Y.createDocFromSnapshot(reopened.ydoc, before, new Y.Doc({ gc: false }));
  t.after(() => cut.destroy());
  const historical = fromState(Y.encodeStateAsUpdate(cut));
  t.after(historical.close);
  assert.deepEqual(historical.document(), original);
});
