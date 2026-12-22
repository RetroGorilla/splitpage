import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { forceCloseDatabase } from "fake-indexeddb";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { eventResult } from "./indexeddb-fixture.ts";
import { DB_NAME, seedReplica, seedSession, STORE_OPTIONS, type OpenReplica } from "./local-store-fixture.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { bindNativeEditor } from "../../../../src/bootstrap/wiring/native-shared-session.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import { sharedEntry } from "../../../../src/bootstrap/wiring/shared-entry.ts";
import { documentTransitions } from "../../../../src/bootstrap/wiring/transition-owners.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { setHome } from "../../../../src/bootstrap/wiring/location-owner.ts";
import { fileConflicts, noteSaveChange } from "../../../../src/bootstrap/wiring/save-owners.ts";
import { notices } from "../../../../src/bootstrap/wiring/ports/effects.ts";
import { settleBeforeCapture } from "../../../../src/bootstrap/wiring/settle-document-input.ts";
import { currentDocument, sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { collaborationSnapshot, retrySharedLocalWrite } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { setCellSelection } from "../../../../src/features/common/cell-selection.ts";

function hook() {
  return (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
    leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
}

function narrationCell(): HTMLElement {
  const cell = document.querySelector<HTMLElement>('#rows .cell-editable[data-field="audioText"]');
  assert.ok(cell);
  return cell;
}

function typeInNarration(text: string): void {
  const narration = narrationCell();
  narration.focus();
  setCellSelection(narration, 0);
  for (const data of text) {
    narration.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data }));
  }
}

const STOPPED = "The shared copy on this device stopped. Your writing was kept in a standalone copy.";

before(async () => {
  window.Element.prototype.scrollBy = () => {};
  window.Element.prototype.scrollIntoView = () => {};
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
  await localFilesOwner().tryResumeLastProject();
});
after(closeApp);

for (const reason of ["stopped", "failed"] as const) {
  test(`a native session closed as ${reason} during Share completion lands standalone and stays editable`, { timeout: 20_000 }, async t => {
    const connections: IDBDatabase[] = [];
    const factory = window.indexedDB, open = factory.open.bind(factory);
    t.mock.method(factory, "open", (name: string, version?: number) => {
      const request = open(name, version);
      if (name === DB_NAME) request.addEventListener("success", () => { connections.push(request.result); });
      return request;
    });
    const replica = await createBrowserNativeLocalStore().open("local-fixture/share-completion-" + reason, STORE_OPTIONS);
    assert.equal(replica.kind, "opened");
    const native = replica.session;
    t.after(async () => {
      if (collaborationSnapshot().active) await hook().leave();
      native.close();
      await replica.closed;
    });
    seedReplica(native, { A: "Shared narration" });
    assert.equal((await replica.flush()).kind, "stored");
    const original = currentDocument()?.docId;
    const said = t.mock.method(notices, "show", () => {});
    setHome("file", { format: "splitpage", name: "source.splitpage", handle: null });
    noteSaveChange();
    fileConflicts().show({ fileName: "source.splitpage", current: null, kind: "project" });
    const started = eventResult<undefined>(), completion = eventResult<boolean>();
    const closed = eventResult<string>();
    native.subscribe(change => { if (change.kind === "closed") closed.resolve(change.reason); });
    const entry = sharedEntry();
    assert.ok(entry);
    const entering = entry.enter(undefined, undefined, undefined, ports => (_doc, failedClose) => ({
      ...bindNativeEditor(ports, native, failedClose).backend,
      async finishEntry() {
        started.resolve(undefined);
        if (!await completion.promise) throw new Error("Could not complete sharing.");
      }
    }));
    try {
      await Promise.race([started.promise, entering.then(outcome => assert.fail(`Share finished early: ${JSON.stringify(outcome)}`))]);
      const anchor = native.commands.anchorText({ beat: "A", cell: "narration" }, 0);
      assert.equal(anchor.kind, "anchored");
      const write = () => native.commands.typeText(anchor.range, "Kept ", {});
      if (reason === "stopped") {
        assert.deepEqual(write(), { kind: "written" });
        const database = connections.findLast(connection => typeof connection.onclose === "function");
        assert.ok(database);
        forceCloseDatabase(database as unknown as Parameters<typeof forceCloseDatabase>[0]);
      } else {
        const failure = new Error("interrupted cleanup");
        native.ydoc.once("afterTransactionCleanup", () => { throw failure; });
        assert.throws(write, failure);
      }
      assert.equal(await closed.promise, reason);
    } finally {
      completion.resolve(true);
    }
    assert.deepEqual(await entering, { ok: false, reason: "enter-failed" });
    assert.equal(collaborationSnapshot().active, false);
    assert.equal(sharedSession(), false);
    assert.notEqual(currentDocument()?.docId, original);
    assert.equal(currentDocument()?.rows[0]?.audioText, "Kept Shared narration");
    assert.equal(fileConflicts().current(), null);
    assert.equal(said.mock.calls.filter(call => String(call.arguments[0]).startsWith("The previous script was not saved to source.splitpage,")).length, 1);

    const cell = narrationCell();
    cell.focus();
    setCellSelection(cell, 0);
    const selection = window.getSelection();
    assert.ok(selection);
    const later = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
    assert.equal(cell.dispatchEvent(later), false);
    settleBeforeCapture();
    assert.equal(currentDocument()?.rows[0]?.audioText, "ZKept Shared narration");
  });
}

test("an immediate Open keeps an interrupted retained edit in the standalone copy", async t => {
  const source = seedSession({ A: "Retained narration" });
  const state = source.encodeState();
  source.close();
  let replica: OpenReplica | undefined;
  t.mock.method(notices, "show", () => {});
  assert.deepEqual(await hook().enterRetained({
    deployment: "local-fixture", script: "interrupted-open", invitation: { token: randomBytes(32).toString("base64url"), state },
    connect: copy => { replica = copy; return () => {}; }
  }), { ok: true });
  t.after(async () => { if (collaborationSnapshot().active) await hook().leave(); });
  assert.ok(replica);
  assert.equal((await replica.flush()).kind, "stored");
  const native = replica.session;
  const at = native.commands.anchorText({ beat: "A", cell: "narration" }, 0);
  assert.equal(at.kind, "anchored");
  native.ydoc.once("afterTransactionCleanup", () => { throw new Error("interrupted cleanup"); });
  assert.throws(() => native.commands.typeText(at.range, "!", {}), /interrupted cleanup/);
  assert.throws(() => documentTransitions().open({
    from: { raw: { title: "Replacement script", rows: [{ id: "R2", audioText: "Replacement words" }] } }, reason: "open"
  }), /shared-copy-unsaved/);
  await replica.closed;
  assert.equal(sharedSession(), false);
  assert.equal(currentDocument()?.rows[0]?.audioText, "!Retained narration");
});

for (const trigger of ["close", "versionchange"] as const) {
  test(`a retained copy whose browser storage stops by ${trigger} lands standalone with a notice and keeps buffered typing`, { timeout: 20_000 }, async t => {
    const source = seedSession({ A: "Retained narration" });
    const state = source.encodeState();
    source.close();
    const script = "store-stop-" + trigger;
    const connections: IDBDatabase[] = [];
    const factory = window.indexedDB, open = factory.open.bind(factory);
    const watch = t.mock.method(factory, "open", (name: string, version?: number) => {
      const request = open(name, version);
      if (name === DB_NAME) request.addEventListener("success", () => { connections.push(request.result); });
      return request;
    });
    const shown: unknown[] = [];
    t.mock.method(notices, "show", (message: unknown) => { shown.push(message); return { dismiss() {} }; });
    let replica: OpenReplica | undefined;
    assert.deepEqual(await hook().enterRetained({
      deployment: "local-fixture", script, invitation: { token: randomBytes(32).toString("base64url"), state },
      connect: copy => { replica = copy; return () => {}; }
    }), { ok: true });
    assert.ok(replica);
    t.after(async () => { if (collaborationSnapshot().active) await hook().leave(); });
    assert.equal((await replica.flush()).kind, "stored");
    watch.mock.restore();
    typeInNarration("Buffered ");

    if (trigger === "versionchange") {
      const upgrade = window.indexedDB.open(DB_NAME, 99);
      await new Promise((resolve, reject) => { upgrade.onsuccess = resolve; upgrade.onerror = () => reject(upgrade.error); });
      upgrade.result.close();
    } else {
      const live = connections.filter(database => typeof database.onclose === "function").at(-1);
      assert.ok(live?.onclose);
      live.onclose.call(live, new window.Event("close"));
    }
    const deadline = Date.now() + 2000;
    while (collaborationSnapshot().active && Date.now() < deadline) await delay(10, undefined, { signal: t.signal });

    assert.equal(replica.session.isClosingOrClosed(), true);
    assert.deepEqual(shown, [STOPPED]);
    assert.equal(collaborationSnapshot().active, false);
    assert.equal(currentDocument()?.rows[0]?.audioText, "Buffered Retained narration");
    const later = new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: "Z" });
    narrationCell().focus();
    setCellSelection(narrationCell(), 0);
    narrationCell().dispatchEvent(later);
    assert.equal(later.defaultPrevented, true);
    settleBeforeCapture();
    assert.equal(currentDocument()?.rows[0]?.audioText, "ZBuffered Retained narration");
    await retrySharedLocalWrite();
    assert.equal(collaborationSnapshot().active, false);
    assert.deepEqual(await hook().leave(), { ok: false, reason: "not-shared" });

    const reopened = await createBrowserNativeLocalStore().open("local-fixture/" + script, STORE_OPTIONS);
    if (trigger === "versionchange") {
      assert.equal(reopened.kind, "failed");
      assert.equal(reopened.reason, "version");
      return;
    }
    assert.equal(reopened.kind, "opened");
    try {
      assert.equal(reopened.session.document().rows[0]?.audioText, "Retained narration");
      assert.notEqual(await reopened.membership?.record(), null);
    } finally {
      reopened.session.close();
      await reopened.closed;
    }
  });
}
