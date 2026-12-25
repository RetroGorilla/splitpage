import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { bootNativeEntrySwitchFixture, stopNativeEntrySwitchFixture, nativeEntrySwitchFixture } from "./native-entry-switch-support.ts";
import { enterSharedSession } from "../../src/bootstrap/wiring/shared-session.ts";
import { openNativeEditor } from "../../src/bootstrap/wiring/native-shared-session.ts";
import { currentDocument, runCommand } from "../../src/bootstrap/wiring/session-owner.ts";
import { confirmSavedNow, unsavedChanges, autoSavePolicy } from "../../src/bootstrap/wiring/save-owners.ts";
import { setHome } from "../../src/bootstrap/wiring/location-owner.ts";
import { documentTransitions } from "../../src/bootstrap/wiring/transition-owners.ts";
import { flushDraftNow } from "../../src/bootstrap/wiring/recovery-owners.ts";
import { draftsTesting } from "../../src/bootstrap/wiring/drafts.ts";
import { useDesktopForTest, restoreDesktop } from "../../src/adapters/desktop/desktop-port.ts";
import { createAutoSavePolicy } from "../../src/application/save/autosave.ts";
import { capabilities } from "../../src/bootstrap/wiring/ports/capabilities.ts";
import { titleCommand } from "../../src/application/commands/title.ts";
import { fakeClock } from "../application/session-fakes.ts";

before(bootNativeEntrySwitchFixture);
after(stopNativeEntrySwitchFixture);

test("C8 an edit admitted during settlement leaves an autosave timer when settlement fails", async () => {
  const f = nativeEntrySwitchFixture();
  setHome("file", { name: "Captured.splitpage", format: "splitpage", handle: {} });
  confirmSavedNow(); autoSavePolicy().setEnabled(true);
  try {
    const ports = { ...f.ports, settle: () => {
      assert.equal(runCommand(titleCommand("Typed during settlement")).kind, "applied");
      throw new Error("settlement failed");
    } };
    assert.deepEqual(await enterSharedSession(ports, (doc, failed) => openNativeEditor(ports, doc, failed).backend),
      { ok: false, reason: "enter-failed" });
    assert.equal(unsavedChanges(), true);
    assert.equal(autoSavePolicy().enabled(), true);
    assert.equal(autoSavePolicy().pending(), true);
  } finally { autoSavePolicy().clear(); setHome("none"); f.close(); }
});

test("C8 an autosave due during settlement is not silently lost on release", async () => {
  const f = nativeEntrySwitchFixture(), clock = fakeClock(); let writes = 0;
  const policy = createAutoSavePolicy({ capability: capabilities, timers: clock, enabledAtStart: () => true,
    due: () => { void Promise.resolve().then(() => { writes++; }); }, changed: () => {} });
  policy.schedule("file");
  try {
    const ports = { ...f.ports, settle: () => {
      clock.advance(2000); throw new Error("settlement failed");
    } };
    assert.deepEqual(await enterSharedSession(ports, (doc, failed) => openNativeEditor(ports, doc, failed).backend),
      { ok: false, reason: "enter-failed" });
    await Promise.resolve();
    assert.equal(writes, 1);
    assert.equal(clock.armed(), 0);
  } finally { policy.stop(); f.close(); }
});

test("C8 settlement draft notification and flush write the admitted edit after failed enter", async () => {
  const f = nativeEntrySwitchFixture(); let writes = 0, sequence = 0, flushing: Promise<unknown> = Promise.resolve(), pending = false;
  useDesktopForTest({ setDocumentState: () => {}, writeDraft: async () => { writes++; return { ok: true, seq: ++sequence, bytes: 1 }; } });
  try {
    assert.equal(runCommand(titleCommand("Unsaved draft")).kind, "applied");
    const status = draftsTesting()?.status as () => { pending: boolean };
    await flushDraftNow(); writes = 0;
    assert.equal(status().pending, false);
    const ports = { ...f.ports, settle: () => {
      assert.equal(runCommand(titleCommand("Draft during settlement")).kind, "applied");
      pending = status().pending;
      flushing = flushDraftNow(); throw new Error("settlement failed");
    } };
    assert.deepEqual(await enterSharedSession(ports, (doc, failed) => openNativeEditor(ports, doc, failed).backend),
      { ok: false, reason: "enter-failed" });
    assert.deepEqual(await flushing, { ok: true, seq: 2, bytes: 1 });
    assert.equal(pending, true);
    assert.equal(writes, 1);
  } finally { restoreDesktop(); f.close(); }
});

for (const kind of ["open", "startNew"] as const) test("C8 admitted leave-first " + kind + " keeps history under its continuation hold", async () => {
  const f = nativeEntrySwitchFixture();
  try {
    const { outcome } = await f.enterNative();
    assert.deepEqual(outcome, { ok: true });
    const arrived = documentTransitions()[kind]({ from: { raw: { title: "Next", rows: [{ id: "N", audioText: "Next words" }] } }, reason: "next script", keep: "Before next script" });
    assert.equal(await arrived.kept, true);
    assert.equal(currentDocument()?.title, "Next");
    assert.deepEqual(f.errors, []);
  } finally { f.close(); }
});
