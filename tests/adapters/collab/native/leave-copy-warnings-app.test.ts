import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { seedSession, type OpenReplica } from "./local-store-fixture.ts";

Object.assign(globalThis, { SPLITPAGE_COLLAB_UI: true });
const { bootApp, closeApp } = await import("../../../../src/test/_app-boot.mjs");
const { requestRetainedLeave } = await import("../../../../src/bootstrap/wiring/collaboration.ts");
const { currentDocument, sharedSession } = await import("../../../../src/bootstrap/wiring/session-owner.ts");
const { appActions } = await import("../../../../src/bootstrap/wiring/ports/actions.ts");
const { notices } = await import("../../../../src/bootstrap/wiring/ports/effects.ts");
const { restoreDesktop, useDesktopForTest } = await import("../../../../src/adapters/desktop/desktop-port.ts");
const { openBrollPanel } = await import("../../../../src/features/broll/panel.ts");

before(async () => {
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
  await localFilesOwner().tryResumeLastProject();
});
after(closeApp);

test("Save a copy first warns about a left-out picture once the copy is written, and not when its dialog is cancelled", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Narration" });
  const state = source.encodeState();
  const row = source.document().rows[0];
  source.close();
  assert.ok(row);
  t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(null, { status: 404 })));
  const { enterRetained } = (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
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

test("Save a copy, from the menu and before leaving, writes the words still in an open box into the copy", { timeout: 10_000 }, async t => {
  const source = seedSession({ A: "Narration" });
  const state = source.encodeState();
  source.close();
  const { enterRetained } = (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
  assert.deepEqual(await enterRetained({
    deployment: "local-fixture", script: "leave-copy-open-box", pictureOrigin: window.location.origin, connect: () => () => {},
    invitation: { state, token: randomBytes(32).toString("base64url") }
  }), { ok: true });
  let copy = "";
  useDesktopForTest({
    setDocumentState: () => {},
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
