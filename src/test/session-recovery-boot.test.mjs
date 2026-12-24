import { SEED_TEXT, bootApp, closeApp } from "./_app-boot.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { currentDocument } from "../bootstrap/wiring/session-owner.ts";

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { liveSession } = await import("../bootstrap/wiring/session-owner.ts");

const raw = JSON.parse(SEED_TEXT);
raw.docId = "d" + "5".repeat(32);
raw.rev = 1;
raw.rows.push({ id: "broll-early", audioText: "One more shot", visualText: "B-roll: drone pickup" });
raw.brollShots = [{ id: "bs-early", name: "drone pickup", origin: "script", notes: "Dawn" }];
const seed = migrateRows(structuredClone(raw));
const mine = JSON.parse(JSON.stringify(seed));
mine.rows[0].audioText = "Recovered from the last session.";
sessionStorage.setItem("splitpage-conflict-stash", JSON.stringify({ at: "2026-10-07T09:00:00.000Z", by: "Sam", base: seed, mine: mine }));

const session = liveSession();
const heard = [];

await bootApp(JSON.stringify(raw), { beforeStart: () => session.subscribe((c) => heard.push(c.kind + ":" + c.epoch + ":" + c.generation)) });

after(closeApp);

test("E4: boot recovery of unsaved work enters the session as a recovery with an epoch of its own, no generation and no undo entry", async () => {
  const { undoOwner } = await import("../bootstrap/wiring/undo.ts");
  const flushEdits = () => undoOwner().flush();
  const undoSizes = () => undoOwner().sizes();
  assert.equal(currentDocument().rows[0].audioText, "Recovered from the last session.");
  assert.deepEqual(heard, ["recovery:1:0"]);
  assert.equal(session.read((doc) => doc), currentDocument());
  assert.equal(session.generation(), 0);
  flushEdits();
  assert.equal(undoSizes().undo, 0);
  assert.equal(sessionStorage.getItem("splitpage-conflict-stash"), null, "the stash was taken");
});

test("boot recovery keeps the file side of a merge free of newly inserted B-roll markers", () => {
  const doc = currentDocument();
  assert.equal(doc.rows.find(row => row.id === "broll-early").visualText, "B-roll: drone pickup");
  assert.equal(doc.brollShots.find(shot => shot.id === "bs-early").notes, "Dawn");
});
