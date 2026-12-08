import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { DB_NAME, MAX_DEVICE_CREDENTIALS_PER_SCRIPT } from "../../../../collab-server/storage.ts";
import { createBrowserNativeLocalStore } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { applyNativePeerUpdate } from "../../../../src/adapters/collab/native/peer-update.ts";
import { collaborationSnapshot } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import type { RetainedSharedScript } from "../../../../src/bootstrap/wiring/retained-shared-script.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { STORE_OPTIONS } from "./local-store-fixture.ts";
import { serverHarness } from "./server-harness.ts";

before(async () => {
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  localStorage.setItem("splitpage-onboarding", JSON.stringify({ v: 1, done: true, skipped: true }));
  await bootApp();
  const { localFilesOwner } = await import("../../../../src/bootstrap/wiring/local-files.ts");
  await localFilesOwner().tryResumeLastProject();
});
after(() => {
  Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
  closeApp();
});

test("approval after a password change restores the retained copy with the granted viewer role", { timeout: 15_000 }, async t => {
  const kit = serverHarness(t, 14_000);
  const run = kit.launch();
  const state = kit.seed();
  const { scriptId, guest, owner } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(guest && owner);
  const scope = `scripts/${scriptId}/sharing-people`;
  const change = (value: unknown) => run.owner(scope, { method: "PATCH", body: JSON.stringify(value) }, owner.token);
  const approve = async (level: "editor" | "viewer") => {
    const response = await run.owner(scope, {}, owner.token);
    assert.equal(response.status, 200);
    const { requests } = await response.json() as { requests: { id: string }[] };
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.ok(request);
    assert.equal((await change(["request", request.id, level])).status, 200);
  };
  assert.equal((await change(["policy", "approval"])).status, 200);
  const token = randomBytes(32).toString("base64url");
  const initial = await run.owner(`scripts/${scriptId}/password-exchange`, {
    method: "POST", body: JSON.stringify({ password: null, requestToken: token, displayName: "Guest" })
  }, guest.token);
  assert.equal(initial.status, 202);
  await approve("editor");

  const app = (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
    leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
  const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  const relayUrl = "ws://127.0.0.1:" + await run.port();
  assert.deepEqual(await app.enterRetained({ deployment: "approval", script: scriptId, relayUrl,
    invitation: { token, guestLinkToken: guest.token, state } }), { ok: true });
  try {
    const password = "Changed link password";
    assert.equal((await run.owner(`scripts/${scriptId}/password`, {
      method: "PUT", body: JSON.stringify({ password })
    }, owner.token)).status, 204);
    while (collaborationSnapshot().refusal !== "password-changed") await delay(10, undefined, { signal: t.signal });
    let requested!: () => void;
    const waiting = new Promise<void>(resolve => { requested = resolve; });
    const controls = retainedSharingControls();
    assert.ok(controls);
    const reconnect = controls.reenter(password, t.signal, requested);
    assert.equal(await Promise.race([waiting, reconnect]), undefined);
    await approve("viewer");
    assert.equal(await reconnect, null);
    while (!collaborationSnapshot().relay.firstSyncDone) await delay(10, undefined, { signal: t.signal });
    assert.equal(retainedSharingControls()?.role, "viewer");
  } finally {
    assert.deepEqual(await app.leave(), { ok: true });
  }
});

for (const reopen of [false, true]) {
  test("a guest approved as viewer can ask again after the next password change" + (reopen ? " and a reopen" : ""),
    { timeout: 30_000 }, async t => {
      const kit = serverHarness(t, 29_000);
      const run = kit.launch();
      const state = kit.seed();
      const { scriptId, guest, owner } = await run.createScriptWithCredentials(randomUUID(), state);
      assert.ok(guest && owner);
      const scope = `scripts/${scriptId}/sharing-people`;
      const change = (value: unknown) => run.owner(scope, { method: "PATCH", body: JSON.stringify(value) }, owner.token);
      const approve = async (level: "editor" | "viewer") => {
        let requests: { id: string }[] = [];
        while (requests.length === 0) {
          const response = await run.owner(scope, {}, owner.token);
          assert.equal(response.status, 200);
          ({ requests } = await response.json() as { requests: { id: string }[] });
          if (requests.length === 0) await delay(20, undefined, { signal: t.signal });
        }
        assert.equal(requests.length, 1);
        const [request] = requests;
        assert.ok(request);
        assert.equal((await change(["request", request.id, level])).status, 200);
      };
      const setPassword = async (password: string) => {
        assert.equal((await run.owner(`scripts/${scriptId}/password`, {
          method: "PUT", body: JSON.stringify({ password })
        }, owner.token)).status, 204);
        while (collaborationSnapshot().refusal !== "password-changed") await delay(10, undefined, { signal: t.signal });
      };
      const synced = async () => {
        while (!collaborationSnapshot().relay.connected || !collaborationSnapshot().relay.firstSyncDone) {
          await delay(10, undefined, { signal: t.signal });
        }
      };
      assert.equal((await change(["policy", "approval"])).status, 200);
      const token = randomBytes(32).toString("base64url");
      assert.equal((await run.owner(`scripts/${scriptId}/password-exchange`, {
        method: "POST", body: JSON.stringify({ password: null, requestToken: token, displayName: "Guest" })
      }, guest.token)).status, 202);
      await approve("editor");

      const app = (window as unknown as { __sharedTest: {
        enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
        leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
        read: () => { app: { title: string } | null };
      } }).__sharedTest;
      const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
      const relayUrl = "ws://127.0.0.1:" + await run.port();
      const deployment = "approval-viewer-" + String(reopen);
      assert.deepEqual(await app.enterRetained({ deployment, script: scriptId, relayUrl,
        invitation: { token, guestLinkToken: guest.token, state } }), { ok: true });
      try {
        await synced();
        const firstPassword = "First changed password";
        await setPassword(firstPassword);
        const title = document.getElementById("doc-title") as HTMLInputElement;
        title.focus();
        title.setSelectionRange(0, 0);
        title.dispatchEvent(new window.InputEvent("beforeinput", {
          bubbles: true, cancelable: true, inputType: "insertText", data: "Unsent "
        }));
        const unsent = app.read().app?.title;
        assert.match(unsent ?? "", /^Unsent /);
        const asked = controls();
        let requested!: () => void;
        const waiting = new Promise<void>(resolve => { requested = resolve; });
        const reconnect = asked.reenter(firstPassword, t.signal, requested);
        assert.equal(await Promise.race([waiting, reconnect]), undefined);
        await approve("viewer");
        assert.equal(await reconnect, null);
        await synced();
        assert.equal(controls().role, "viewer");

        const secondPassword = "Second changed password";
        await setPassword(secondPassword);
        if (reopen) {
          const formats = (window as unknown as { __splitpageFormats: { openFile: (file: File) => Promise<unknown> } }).__splitpageFormats;
          await formats.openFile(new File([JSON.stringify({ schema: 2, title: "Separate script", paragraphsDecided: true,
            rows: [{ id: "separate", audioText: "Separate narration" }] })], "separate.splitpage"));
          while (sharedSession()) await delay(10, undefined, { signal: t.signal });
          assert.deepEqual(await app.enterRetained({ deployment, script: scriptId, relayUrl }), { ok: true });
          while (collaborationSnapshot().refusal !== "password-changed") await delay(10, undefined, { signal: t.signal });
        }
        assert.equal(app.read().app?.title, unsent);
        const reenter = document.querySelector<HTMLButtonElement>("#collab-access-reenter-password");
        assert.ok(reenter);
        while (reenter.hidden || collaborationSnapshot().passwordRecoveryCheck !== null || !document.getElementById("link-password-modal")) {
          if (!reenter.hidden && collaborationSnapshot().passwordRecoveryCheck === null) reenter.click();
          await delay(10, undefined, { signal: t.signal });
        }
        const field = document.querySelector<HTMLInputElement>("#link-password-modal input");
        const submit = document.querySelector<HTMLButtonElement>("#link-password-modal [type=submit]");
        assert.ok(field && submit);
        while (field.disabled || submit.disabled) await delay(10, undefined, { signal: t.signal });
        field.value = secondPassword;
        submit.click();
        await approve("editor");
        while (document.getElementById("link-password-modal")) await delay(10, undefined, { signal: t.signal });
        await synced();
        assert.equal(collaborationSnapshot().refusal, null);
        assert.equal(controls().role, "guest");
        assert.equal(app.read().app?.title, unsent);
        const ownerCopy = kit.copy(await run.port(), undefined, scriptId, owner.token);
        await kit.until(() => ownerCopy.session.document().title === unsent || undefined);
        assert.deepEqual(await app.leave(), { ok: true });
      } finally {
        document.querySelector<HTMLButtonElement>("#link-password-modal [data-dialog-cancel]")?.click();
        if (retainedSharingControls()) await app.leave();
      }
      function controls() {
        const current = retainedSharingControls();
        assert.ok(current);
        return current;
      }
    });
}

test("an approved request token is used after a failed credential write once the request expires", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t, 19_000);
  const run = kit.launch();
  const state = kit.seed();
  const { scriptId, guest, owner } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(guest && owner);
  const scope = `scripts/${scriptId}/sharing-people`;
  const change = (value: unknown) => run.owner(scope, { method: "PATCH", body: JSON.stringify(value) }, owner.token);
  const approve = async () => {
    const response = await run.owner(scope, {}, owner.token);
    assert.equal(response.status, 200);
    const [request] = (await response.json() as { requests: { id: string }[] }).requests;
    assert.ok(request);
    assert.equal((await change(["request", request.id, "editor"])).status, 200);
  };
  assert.equal((await change(["policy", "approval"])).status, 200);
  const token = randomBytes(32).toString("base64url");
  assert.equal((await run.owner(`scripts/${scriptId}/password-exchange`, {
    method: "POST", body: JSON.stringify({ password: null, requestToken: token, displayName: "Guest" })
  }, guest.token)).status, 202);
  await approve();
  const app = (window as unknown as { __sharedTest: {
    enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
    leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
  } }).__sharedTest;
  const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
  assert.deepEqual(await app.enterRetained({ deployment: "approval-write", script: scriptId,
    relayUrl: "ws://127.0.0.1:" + await run.port(), invitation: { token, guestLinkToken: guest.token, state } }), { ok: true });
  try {
    const password = "Changed link password";
    assert.equal((await run.owner(`scripts/${scriptId}/password`, {
      method: "PUT", body: JSON.stringify({ password })
    }, owner.token)).status, 204);
    while (collaborationSnapshot().refusal !== "password-changed") await delay(10, undefined, { signal: t.signal });
    let failWrites = false;
    const put = IDBObjectStore.prototype.put;
    t.mock.method(IDBObjectStore.prototype, "put", function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore["put"]>) {
      if (failWrites && this.name === "invitations") throw new Error("Fixture write failure");
      return put.apply(this, args);
    });
    let requested!: () => void;
    const waiting = new Promise<void>(resolve => { requested = resolve; });
    const controls = retainedSharingControls();
    assert.ok(controls);
    const first = controls.reenter(password, t.signal, requested);
    assert.equal(await Promise.race([waiting, first]), undefined);
    failWrites = true;
    await approve();
    assert.equal(await first, "password-save-failed");
    failWrites = false;
    {
      using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
      db.prepare("UPDATE join_requests SET expires_at = 1 WHERE script_id = ?").run(scriptId);
    }
    assert.equal(await controls.reenter(password, t.signal), null);
    while (!collaborationSnapshot().relay.connected || !collaborationSnapshot().relay.firstSyncDone) {
      await delay(10, undefined, { signal: t.signal });
    }
    assert.equal(collaborationSnapshot().refusal, null);
    assert.equal(retainedSharingControls()?.role, "guest");
  } finally {
    assert.deepEqual(await app.leave(), { ok: true });
  }
});

for (const [scenario, title] of [
  ["eligible", "a returning guest can re-enter the password after their device credential is pruned"],
  ["changed", "a returning guest can re-enter a changed password using the existing relay exchange"],
  ["removed", "a returning guest can reconnect after the owner removes the password"],
  ["reset", "a pruned device cannot re-enter after the guest link is reset"],
  ["retry", "an unavailable relay keeps password recovery retryable until the link check succeeds"]
] as const) {
  test(title, { timeout: 25_000 }, async t => {
    const relay = serverHarness(t);
    const run = relay.launch();
    const state = relay.seed();
    const password = "Guest link password";
    const recoveryPassword = scenario === "changed" ? "Changed guest link password" : password;
    const { scriptId, guest, owner } = await run.createScriptWithCredentials(randomUUID(), state, undefined, password);
    assert.ok(guest && owner);
    const guestLinkToken = guest.token;
    async function exchange() {
      const response = await run.owner(`scripts/${scriptId}/password-exchange`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password })
      }, guestLinkToken);
      assert.equal(response.status, 200);
      return (await response.json() as { token: string }).token;
    }
    const token = await exchange();
    const deployment = "guest-reentry";
    const name = deployment + "/" + scriptId;
    const copy = await createBrowserNativeLocalStore().open(name, STORE_OPTIONS);
    assert.equal(copy.kind, "opened");
    assert.ok(copy.membership);
    try {
      assert.equal(applyNativePeerUpdate(copy.session, state), true);
      assert.equal((await copy.flush()).kind, "stored");
      await copy.membership.join({ role: "guest", token, guestLinkToken });
    } finally {
      copy.session.close();
      await copy.closed;
    }
    if (scenario === "changed" || scenario === "removed") {
      const response = await run.owner(`scripts/${scriptId}/password`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: scenario === "removed" ? null : recoveryPassword })
      }, owner.token);
      assert.equal(response.status, 204);
    } else {
      for (let count = 0; count < MAX_DEVICE_CREDENTIALS_PER_SCRIPT; count++) await exchange();
    }

    if (scenario === "reset") {
      const response = await run.owner(`scripts/${scriptId}/reset`, { method: "POST" }, owner.token);
      assert.equal(response.status, 200);
    }
    let checks = 0;
    const fetchFromRelay = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input: URL, init?: RequestInit) => {
      if (init?.method === "POST" && init.body === JSON.stringify({ password: null }) && input.pathname.endsWith("/password-exchange")) {
        checks++;
        if (scenario === "retry") {
          if (checks === 1) return Promise.resolve(new Response(null, { status: 429 }));
          if (checks === 2) return Promise.resolve(new Response(null, { status: 503 }));
          if (checks === 3) return Promise.reject(new TypeError("Relay unavailable"));
        }
        if (scenario === "removed" && checks === 2) return Promise.resolve(new Response(null, { status: 429 }));
      }
      return fetchFromRelay(input, init);
    });
    const app = (window as unknown as { __sharedTest: {
      enterRetained: (entry: RetainedSharedScript) => Promise<SharedSwitchOutcome>;
      leave: () => SharedSwitchOutcome | Promise<SharedSwitchOutcome>;
    } }).__sharedTest;
    assert.deepEqual(await app.enterRetained({ deployment, script: scriptId, relayUrl: "ws://127.0.0.1:" + await run.port() }), { ok: true });
    try {
      const reenter = document.querySelector<HTMLButtonElement>("#collab-access-reenter-password");
      if (scenario === "retry") {
        const retry = document.querySelector<HTMLButtonElement>("#collab-access-retry");
        for (const attempt of [1, 2, 3]) {
          while (!collaborationSnapshot().refusal && (!retry || retry.hidden || retry.disabled)) {
            await delay(10, undefined, { signal: t.signal });
          }
          assert.equal(collaborationSnapshot().refusal, null);
          assert.ok(retry);
          assert.equal(checks, attempt);
          assert.equal(reenter?.hidden, true);
          assert.equal(document.getElementById("collab-access-banner")?.hidden, false);
          assert.match(document.getElementById("collab-access-title")?.textContent ?? "", /^Offline/);
          assert.match(document.getElementById("collab-access-text")?.textContent ?? "", /Could not reach the relay/);
          if (attempt === 1) {
            const dismiss = document.querySelector<HTMLButtonElement>("#collab-access-dismiss");
            const save = document.querySelector<HTMLButtonElement>("#btn-save");
            assert.ok(dismiss && save);
            dismiss.click();
            assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
            assert.match(save.textContent ?? "", /^Offline/);
            save.click();
            assert.equal(document.getElementById("collab-access-banner")?.hidden, false);
            assert.equal(document.activeElement, retry);
          }
          retry.click();
        }
      }
      while (!collaborationSnapshot().refusal && collaborationSnapshot().passwordRecoveryCheck !== "retryable") {
        await delay(10, undefined, { signal: t.signal });
      }
      assert.equal(collaborationSnapshot().passwordRecoveryCheck, null);
      if (scenario === "reset") {
        assert.equal(reenter?.hidden, true);
        assert.match(document.getElementById("collab-access-text")?.textContent ?? "", /^Your access to this shared script was removed\./);
        return;
      }
      assert.equal(reenter?.hidden, false);
      assert.match(document.getElementById("collab-access-text")?.textContent ?? "",
        scenario === "changed" || scenario === "removed" ? /The link password changed/ : /Re-enter the link password/);
      const checksBeforeDialog = scenario === "retry" ? 4 : 1;
      assert.equal(checks, checksBeforeDialog);
      reenter?.click();
      if (scenario === "removed") {
        const retry = document.querySelector<HTMLButtonElement>("#link-password-modal [type=submit]");
        assert.ok(retry);
        while (retry.disabled) await delay(10, undefined, { signal: t.signal });
        assert.equal(retry.textContent, "Try again");
        assert.match(document.querySelector("#link-password-modal [role=status]")?.textContent ?? "", /Could not reach the relay/);
        retry.click();
        while (!collaborationSnapshot().relay.connected || !collaborationSnapshot().relay.firstSyncDone) {
          await delay(10, undefined, { signal: t.signal });
        }
        assert.equal(collaborationSnapshot().refusal, null);
        assert.equal(checks, checksBeforeDialog + 2);
        assert.equal(document.getElementById("link-password-modal"), null);
        return;
      }
      const field = document.querySelector<HTMLInputElement>("#link-password-modal input");
      const reconnect = document.querySelector<HTMLButtonElement>("#link-password-modal [type=submit]");
      assert.ok(field && reconnect);
      assert.equal(checks, checksBeforeDialog);
      assert.equal(reconnect.disabled, false);
      assert.equal(field.autocomplete, "current-password");
      assert.equal(document.activeElement, field);
      field.value = recoveryPassword;
      reconnect.click();
      while (!collaborationSnapshot().relay.connected || !collaborationSnapshot().relay.firstSyncDone) {
        await delay(10, undefined, { signal: t.signal });
      }
      assert.equal(collaborationSnapshot().refusal, null);
      assert.equal(checks, checksBeforeDialog);
      assert.equal(document.getElementById("link-password-modal"), null);
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
    } finally {
      document.querySelector<HTMLButtonElement>("#link-password-modal [data-dialog-cancel]")?.click();
      assert.deepEqual(await app.leave(), { ok: true });
    }
  });
}
