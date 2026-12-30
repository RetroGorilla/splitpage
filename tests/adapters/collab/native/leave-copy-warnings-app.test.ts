import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { desktopTestCipher, replicasAt } from "./desktop-local-store-fixture.ts";
import { makeFakeDesktopBackend } from "../../../../src/adapters/desktop/fake-desktop.ts";
import { OLDER_FORMATS, olderState, seedSession, STORE_OPTIONS, type OpenReplica } from "./local-store-fixture.ts";
import { sharedHook } from "./shared-hook.ts";
import { structureScript } from "./structure-harness.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";

Object.assign(globalThis, { SPLITPAGE_COLLAB_UI: true });
const { bootApp, closeApp } = await import("../../../../src/test/_app-boot.mjs");
const { requestRetainedLeave } = await import("../../../../src/bootstrap/wiring/collaboration.ts");
const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
const { currentDocument, sharedSession } = await import("../../../../src/bootstrap/wiring/session-owner.ts");
const { flushDraftNow } = await import("../../../../src/bootstrap/wiring/recovery-owners.ts");
const { appActions } = await import("../../../../src/bootstrap/wiring/ports/actions.ts");
const { notices } = await import("../../../../src/bootstrap/wiring/ports/effects.ts");
const { restoreDesktop, useDesktopForTest } = await import("../../../../src/adapters/desktop/desktop-port.ts");
const { openBrollPanel } = await import("../../../../src/features/broll/panel.ts");

before(async () => {
  await bootApp(undefined, { onboarded: true });
  const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
  await localFilesOwner().tryResumeLastProject();
});
after(closeApp);

const LEAVE_HINT = {
  owner: "The script will stay shared. This computer will give up its owner controls and remove its local shared copy. You can save a separate project first.",
  guest: "Leaving disconnects this device and removes its shared copy. You can save a separate project first."
};
for (const format of OLDER_FORMATS) for (const role of ["owner", "guest"] as const) {
  test(`leaving a Format ${format} copy tells its ${role} what is given up`, { timeout: 10_000 }, async t => {
    const entry = { deployment: "older-leave", script: `${format}-${role}` };
    const copy = await createBrowserNativeLocalStore().open(entry.deployment + "/" + entry.script, STORE_OPTIONS);
    assert.equal(copy.kind, "opened");
    assert.equal(copy.seed(olderState(format, structureScript({ A: "Narration" }))), true);
    await copy.membership?.join({ role, token: randomBytes(32).toString("base64url") });
    copy.session.close();
    assert.equal((await copy.closed).kind, "stored");
    t.after(async () => {
      document.querySelector<HTMLButtonElement>("#leave-script-modal [data-dialog-cancel]")?.click();
      if (sharedSession()) await sharedHook().leave();
    });
    assert.deepEqual(await sharedHook().enterRetained({ ...entry, relayUrl: "ws://127.0.0.1:9" }), { ok: true });
    assert.equal(requestRetainedLeave(), true);
    assert.equal(document.querySelector("#leave-script-modal .modal-hint")?.textContent, LEAVE_HINT[role]);
    assert.equal(retainedSharingControls()?.role, "viewer", "the menu and the people panel stay read-only");
  });
}

test("Save a copy first warns about a left-out picture once the copy is written, and not when its dialog is cancelled", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Narration" });
  const state = source.encodeState();
  const row = source.document().rows[0];
  source.close();
  assert.ok(row);
  t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(null, { status: 404 })));
  const { enterRetained } = sharedHook();
  let replica: OpenReplica | undefined;
  assert.deepEqual(await enterRetained({
    deployment: "local-fixture", script: "leave-copy", pictureOrigin: window.location.origin,
    connect: copy => { replica = copy; return () => {}; },
    invitation: { state, token: randomBytes(32).toString("base64url") }
  }), { ok: true });
  assert.equal(replica?.session.commands.setField({ kind: "gallery", id: row.id }, {
    imageRef: { sha256: "f".repeat(64), width: 1, height: 1, mime: "image/png" }, imageName: "Pending reference.png"
  }).kind, "written");
  while (!JSON.stringify(currentDocument()?.rows).includes("Pending reference.png")) await delay(10, undefined, { signal: t.signal });

  const show = t.mock.method(notices, "show", () => {});
  const shown = () => show.mock.calls.map(call => String(call.arguments[0]));
  let cancelled = true;
  const steps: string[] = [];
  useDesktopForTest({
    setDocumentState: () => {},
    writeDraft: () => Promise.resolve({ ok: true, seq: 1, bytes: 1 }),
    async saveFileDialog({ suggestedName }) {
      assert.deepEqual(shown(), []);
      steps.push("choose");
      return cancelled ? null : { id: "fixture", name: String(suggestedName) };
    },
    async writeFile(_id, bytes) {
      assert.deepEqual(shown(), []);
      steps.push("write");
      return { lastModified: 1, size: bytes.byteLength };
    }
  });
  t.after(restoreDesktop);
  assert.equal(requestRetainedLeave(), true);
  const button = document.querySelector<HTMLButtonElement>("[data-save-copy]");
  assert.ok(button);
  button.click();
  while (button.disabled) await delay(10, undefined, { signal: t.signal });
  assert.deepEqual(steps.splice(0), ["choose"]);
  assert.deepEqual(shown(), []);
  assert.equal(sharedSession(), true);

  cancelled = false;
  button.click();
  while (document.querySelector("#leave-script-modal")) await delay(10, undefined, { signal: t.signal });
  assert.deepEqual(steps, ["choose", "write"]);
  assert.equal(shown()[0], "Saved a separate copy");
  assert.match(shown()[1] ?? "", /^Pictures left out of .*Pending reference\.png$/);
  assert.equal(sharedSession(), false);
});

for (const [recent, place] of [[true, "in Recent"], [false, "on this device"]] as const) {
  test(`a shared copy that stays closes the Leave dialog and says once that it is still ${place}`, { timeout: 10_000 }, async t => {
    const source = seedSession({ A: "Narration" });
    const state = source.encodeState(), script = "leave-copy-stays-" + String(recent);
    source.close();
    const directory = await mkdtemp(join(tmpdir(), "splitpage-copy-stays-"));
    let refused = false;
    useDesktopForTest({
      ...makeFakeDesktopBackend(),
      nativeReplica: replicasAt(directory, undefined, desktopTestCipher(randomBytes(32))).window().invoke,
      writeDraft: () => Promise.resolve(refused ? { ok: false, code: "ENOSPC" } : { ok: true, seq: 1, bytes: 1 }),
      listRecents: () => Promise.resolve(recent ? [{ shared: true, fileId: "shared:local-fixture/" + script, name: "Left", title: "Left", at: 1 }] : [])
    } as unknown as Parameters<typeof useDesktopForTest>[0]);
    t.after(async () => {
      refused = false;
      await flushDraftNow();
      restoreDesktop();
      await rm(directory, { recursive: true, force: true });
    });
    assert.deepEqual(await sharedHook().enterRetained({
      deployment: "local-fixture", script, relayUrl: "ws://127.0.0.1:9/",
      invitation: { state, token: randomBytes(32).toString("base64url") }
    }), { ok: true });
    const show = t.mock.method(notices, "show", () => {});
    refused = true;
    assert.equal(requestRetainedLeave(), true);
    document.querySelector<HTMLButtonElement>("[data-leave-script]")?.click();
    while (document.querySelector("#leave-script-modal")) await delay(10, undefined, { signal: t.signal });
    await delay(10);
    assert.equal(sharedSession(), false);
    assert.deepEqual(show.mock.calls.map(call => String(call.arguments[0])).filter(text => text.includes("shared copy")),
      [`You left the shared script. Its shared copy could not be removed and is still ${place}.`]);
  });
}

test("Save a copy, from the menu and before leaving, writes the words still in an open box into the copy", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Narration" });
  const state = source.encodeState();
  source.close();
  const { enterRetained } = sharedHook();
  assert.deepEqual(await enterRetained({
    deployment: "local-fixture", script: "leave-copy-open-box", pictureOrigin: window.location.origin, connect: () => () => {},
    invitation: { state, token: randomBytes(32).toString("base64url") }
  }), { ok: true });
  let copy = "";
  useDesktopForTest({
    setDocumentState: () => {},
    writeDraft: () => Promise.resolve({ ok: true, seq: 1, bytes: 1 }),
    saveFileDialog: ({ suggestedName }) => Promise.resolve({ id: "fixture", name: String(suggestedName) }),
    writeFile: (_id, bytes) => { copy = new TextDecoder().decode(bytes); return Promise.resolve({ lastModified: 1, size: bytes.byteLength }); }
  });
  t.after(restoreDesktop);
  openBrollPanel();
  const type = (words: string): void => {
    const box = document.getElementById("broll-add-input") as HTMLInputElement;
    box.value = words;
    box.dispatchEvent(new window.InputEvent("input", { bubbles: true }));
  };
  type("Harbour");
  assert.equal(appActions.invoke("save-as", "menu").kind, "ran");
  while (!copy) await delay(10, undefined, { signal: t.signal });
  assert.match(copy, /Harbour/);
  type("City at night");
  assert.equal(requestRetainedLeave(), true);
  document.querySelector<HTMLButtonElement>("[data-save-copy]")?.click();
  while (document.querySelector("#leave-script-modal")) await delay(10, undefined, { signal: t.signal });
  assert.match(copy, /City at night/);
});
