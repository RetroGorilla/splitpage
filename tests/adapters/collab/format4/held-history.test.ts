import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { TestContext } from "node:test";
import * as Y from "yjs";
import { dom } from "../../../../src/test/_dom.mjs";
import { openFormat4LiveSession } from "../../../../src/adapters/collab/format4/live-session.ts";
import type { Format4StandaloneWrites } from "../../../../src/adapters/collab/format4/live-session.ts";
import { decodeNativeValue, nativeFieldKey } from "../../../../src/adapters/collab/native/values.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { scriptCellOf } from "../../../../src/bootstrap/richtext.ts";
import { written } from "../native/restore-harness.ts";

after(() => { dom.window.close(); });

const options = { actor: "Ann", sanitize: (value: unknown) => String(value), noticeJournal: true as const };
const at = "2026-12-17T00:00:00.000Z";

function solo(t: TestContext, fields: Record<string, unknown> = {}) {
  let writes: Format4StandaloneWrites | undefined;
  const document = migrateRows({ schema: 2, title: "Solo", docId: "d" + "a".repeat(32),
    rows: [{ id: "A", audioText: "alpha", visualText: "Wide" }], ...fields });
  const session = openFormat4LiveSession({ kind: "document", document,
    conversion: { cells: scriptCellOf, creation: "solo", at, by: "Ann" } }, options, value => { writes = value; });
  t.after(session.close);
  assert.ok(writes);
  return { session, writes };
}

const image = { sha256: "a".repeat(64), width: 10, height: 20, mime: "image/png" };
const picture2 = { sha256: "b".repeat(64), width: 10, height: 20, mime: "image/png" };
for (const held of [false, true]) for (const steps of [1, 2]) test(`${held ? "a held" : "an open"} history, ${steps} gallery step(s) undone: a hand-deleted name keeps its stored shot`, t => {
  const { session } = solo(t, {
    rows: [{ id: "A", audioText: "alpha", imageRef: image, visualText: "" }]
  });
  const c = session.commands;
  const seen = () => {
    const line = session.document().rows[0]?.visualText ?? "", record = [...session.ydoc.getMap("shots").values()][0] as Y.Map<unknown>;
    return [line.replace(/<[^>]+>/g, ""), decodeNativeValue(record.get(nativeFieldKey("name")))?.value, decodeNativeValue(record.get(nativeFieldKey("desc")))?.value];
  };
  const at0 = c.anchorText({ beat: "A", cell: "visual" }, 0, 0);
  assert.equal(at0.kind, "anchored");
  written(c.typeText(at0.range, "B-roll: ", {}));
  c.closeBroll("A");
  const at1 = c.anchorText({ beat: "A", cell: "visual" }, 2, 2);
  assert.equal(at1.kind, "anchored");
  written(c.typeText(at1.range, "drone - over the lake", {}));
  session.stopCapturing();
  c.closeBroll("A");
  const span = c.anchorText({ beat: "A", cell: "visual" }, 2, 2 + "drone - over the lake".length);
  assert.equal(span.kind, "anchored");
  written(c.deleteText(span.range));
  session.stopCapturing();
  c.closeBroll("A");
  const before = seen();
  const hold = held ? session.undoMarks.hold() : null;
  written(c.setField({ kind: "gallery", id: "A" }, { imageRef: null }));
  if (steps === 2) written(c.setField({ kind: "gallery", id: "A" }, { imageRef: picture2 }));
  written(c.undo());
  if (steps === 2) written(c.undo());
  hold?.release();
  assert.deepEqual(seen(), before);
  written(c.undo());
});

test("a held Format 4 history takes no step that was there, also past a step a co-writer emptied", t => {
  const { session } = solo(t);
  const c = session.commands;
  const audio = () => session.document().rows[0]?.audioText;
  const type = (text: string) => {
    const at = c.anchorText({ beat: "A", cell: "narration" }, 0, 0);
    assert.equal(at.kind, "anchored");
    written(c.typeText(at.range, text, {}));
    session.stopCapturing();
  };
  type("x");
  const hold = session.undoMarks.hold();
  type("y");
  const peer = openFormat4LiveSession({ kind: "state", state: session.encodeState() }, options);
  t.after(peer.close);
  const span = peer.commands.anchorText({ beat: "A", cell: "narration" }, 0, 1);
  assert.equal(span.kind, "anchored");
  written(peer.commands.deleteText(span.range));
  Y.applyUpdate(session.ydoc, peer.encodeState());
  assert.equal(hold.allows("undo"), true);
  c.undo();
  assert.equal(audio(), "xalpha");
  assert.equal(hold.allows("undo"), false);
  hold.release();
  written(c.undo());
  assert.equal(audio(), "alpha");
});
