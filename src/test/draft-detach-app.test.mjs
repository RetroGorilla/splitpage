import "./_dom.mjs";
import { openSoloDocument, replaceNarration as edit, testOnBothEditors } from "./_m4-solo.mjs";
import { bootApp, closeApp } from "./_app-boot.mjs";
import { after } from "node:test";
import assert from "node:assert/strict";

localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
await bootApp();
after(closeApp);

const { migrateRows } = await import("../bootstrap/document-ports.ts");
const { flushDraftNow } = await import("../bootstrap/wiring/recovery-owners.ts");
const { draftSource, draftsTesting } = await import("../bootstrap/wiring/drafts.ts");
const { useDesktopForTest, restoreDesktop } = await import("../adapters/desktop/desktop-port.ts");

testOnBothEditors("through the real draft wiring, a detached writer writes and discards nothing and resumes with increasing sequence numbers", async () => {
  let floor = -Infinity;
  const sent = [], discards = [];
  useDesktopForTest({ writeDraft: async payload => {
    sent.push(payload.seq);
    if (payload.seq <= floor) return { ok: false, code: "STALE_SEQ" };
    floor = payload.seq;
    return { ok: true, seq: payload.seq };
  }, discardDraft: async seq => { discards.push(seq); return { ok: true }; }, setDocumentState: () => {}, draftRestoreDone: () => {} });
  try {
    openSoloDocument(migrateRows({ title: "Detach", rows: [{ id: "r1", audioText: "Hello", visualText: "" }] }));
    edit("Source");
    assert.equal((await flushDraftNow()).ok, true);
    assert.equal(sent.length, 1);
    draftsTesting().noteChange();
    assert.deepEqual(draftSource.detachSource(), { ok: false, reason: "pending" });
    assert.equal((await flushDraftNow()).ok, true);
    assert.equal(draftSource.detachRefusal(), null);
    assert.deepEqual(draftSource.detachSource(), { ok: true });
    edit("While detached");
    assert.deepEqual(await flushDraftNow(), { ok: false, code: "DETACHED" });
    assert.deepEqual(await flushDraftNow({ keep: true }), { ok: false, code: "DETACHED" });
    assert.deepEqual(sent.length, 1);
    assert.equal(draftSource.resumeWriting(), true);
    assert.equal(draftSource.resumeWriting(), false);
    edit("After resume");
    const result = await flushDraftNow();
    assert.equal(result.ok, true, JSON.stringify({ result, sent }));
    assert.equal(sent.length, 2);
    assert.ok(sent[1] > sent[0]);
    assert.deepEqual(discards, []);
  } finally {
    draftSource.resumeWriting();
    restoreDesktop();
  }
});
