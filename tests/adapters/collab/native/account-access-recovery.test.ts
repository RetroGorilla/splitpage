import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp, rewireRunningApp } from "../../../../src/test/_app-boot.mjs";
import { createBrowserRelayAccount } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { collaborationSnapshot } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { setCellSelection } from "../../../../src/features/common/cell-selection.ts";
import { sharedSaveStatus } from "../../../../src/application/save/status.ts";
import { finishStartup, sharedHook as hook } from "./shared-hook.ts";
import { eventResult, idbResult } from "./indexeddb-fixture.ts";
import { DB_NAME } from "./local-store-fixture.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

function waiter(t: TestContext, timeout: number) {
  return async function waitFor(check: () => boolean | undefined, message: string) {
    const signal = AbortSignal.any([t.signal, AbortSignal.timeout(timeout)]);
    while (!check()) {
      await delay(10, undefined, { signal })
        .catch(() => assert.fail(`${message}: ${JSON.stringify(collaborationSnapshot())}`));
    }
  };
}

const ok = { ok: true };
const reopenMessage = "Your access changed. Reopen this script to use it.";

before(async () => {
  window.requestAnimationFrame ??= callback => window.setTimeout(() => callback(0), 0);
  window.cancelAnimationFrame ??= handle => window.clearTimeout(handle);
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  Reflect.set(globalThis, "SPLITPAGE_TEST_HOOKS", true);
  await bootApp(undefined, { onboarded: true });
  await finishStartup();
});

after(() => {
  Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
  Reflect.deleteProperty(globalThis, "SPLITPAGE_TEST_HOOKS");
  closeApp();
});

for (const outcome of ["denied", "busy", "offline", "viewer", "viewer promoted to editor"] as const) {
  test(`account access recovery handles ${outcome} without showing a removal while it checks`, { timeout: 15_000 }, async t => {
    const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
    t.after(async () => { await hook().leave(); });
    const waitFor = waiter(t, 4_000);
    const kit = serverHarness(t, 10_000);
    const deployment = `account-recovery-${outcome.replaceAll(" ", "-")}`;
    const run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: deployment });
    const port = await run.port();
    const origin = `http://127.0.0.1:${port}`;
    const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
    assert.ok(owner && guest);
    const promoted = outcome === "viewer promoted to editor";
    const viewer = outcome === "viewer" || promoted;
    const { accountId, code } = await run.account("Test account");
    const request = globalThis.fetch;
    const signedIn = createBrowserRelayAccount({ request: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("Origin", ORIGIN);
      return request(input, { ...init, headers });
    } });
    assert.equal((await signedIn(origin, deployment, ["enrol", code, "Browser"])).kind, "signed-in");
    if (viewer) {
      const response = await run.owner(`scripts/${scriptId}/sharing-people`, { method: "PATCH",
        body: JSON.stringify(["member", accountId, "viewer"]) });
      assert.equal(response.status, 200);
    } else {
      const response = await run.owner(`accounts/${accountId}/hosting`, { method: "PATCH", body: '{"canHost":true,"maxScripts":2}' });
      assert.equal(response.status, 204);
    }
    const previous = await signedIn(origin, deployment, viewer ? ["exchange", scriptId] : ["claim", scriptId, owner.token]);
    assert.equal(previous.kind, "credential");
    kit.redact(previous.token);
    const finishExchange = eventResult<undefined>();
    let exchanges = 0;
    let editorToken: string | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === `${origin}/api/scripts/${scriptId}/account-credential`) {
        if (++exchanges === 1) await finishExchange.promise;
        if (promoted) {
          const headers = new Headers(init?.headers);
          headers.set("Origin", ORIGIN);
          const response = await request(input, { ...init, headers });
          if (response.status === 201) {
            const grant = await response.clone().json() as { token: string };
            editorToken = grant.token;
            kit.redact(editorToken);
          }
          return response;
        }
        if (outcome === "denied" || viewer) return Response.json({ reason: "not-member" }, { status: 403 });
        if (exchanges <= (outcome === "offline" ? 2 : 1)) return new Response(null, { status: 503 });
        return Response.json({ id: guest.id, token: guest.token, level: "editor" }, { status: 201 });
      }
      return request(input, init);
    });
    const entry = { deployment, script: scriptId, relayUrl: `ws://127.0.0.1:${port}` };
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token: previous.token, accountLevel: viewer ? "viewer" : "owner" } }), ok);
    await waitFor(() => collaborationSnapshot().relay.firstSyncDone, "The initial access did not sync");
    if (promoted) {
      const response = await run.owner(`scripts/${scriptId}/sharing-people`, { method: "PATCH",
        body: JSON.stringify(["member", accountId, "editor"]) });
      assert.equal(response.status, 200);
    } else assert.equal((await run.owner(`invitations/${previous.id}`, { method: "DELETE" })).status, 204);
    await waitFor(() => exchanges > 0, "The access exchange did not start");
    assert.equal(collaborationSnapshot().refusal, null);
    assert.equal(collaborationSnapshot().relay.connected, false);
    assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
    if (outcome === "viewer") {
      assert.equal(await retainedSharingControls()?.ownership?.install(owner.token, "owner"), "reopen");
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
    }
    finishExchange.resolve(undefined);
    if (outcome === "denied") {
      await waitFor(() => collaborationSnapshot().refusal === "access-removed", "The denial did not appear");
      assert.equal(document.getElementById("collab-access-banner")?.hidden, false);
    } else if (viewer) {
      await waitFor(() => document.querySelector("#toast-host .toast.is-sticky")?.textContent === reopenMessage,
        "The reopen notice did not appear");
      assert.equal(collaborationSnapshot().refusal, null);
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
      if (promoted) {
        assert.ok(editorToken);
        const db = await idbResult(window.indexedDB.open(DB_NAME));
        try {
          const key = `${deployment}/${scriptId}`;
          const record = await idbResult(db.transaction("invitations").objectStore("invitations").get(key));
          assert.equal(record?.token === editorToken && record.role === "guest" && record.accountEditor === true, true);
        } finally { db.close(); }
      }
      await rewireRunningApp({});
      await finishStartup();
      assert.deepEqual(await hook().enterRetained(entry), ok);
      await waitFor(() => collaborationSnapshot().relay.firstSyncDone, "The new access did not sync");
      assert.equal(retainedSharingControls()?.role, promoted ? "guest" : "owner");
      assert.equal(retainedSharingControls()?.accountEditor, promoted);
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
    } else {
      if (outcome === "offline") {
        await waitFor(() => collaborationSnapshot().passwordRecoveryCheck === "retryable", "The retry did not appear");
        assert.equal(collaborationSnapshot().refusal, null);
        document.getElementById("collab-access-retry")?.click();
      }
      await waitFor(() => retainedSharingControls()?.accountEditor && collaborationSnapshot().relay.firstSyncDone, "The editor access did not sync");
      assert.equal(exchanges, outcome === "offline" ? 3 : 2);
      assert.equal(collaborationSnapshot().refusal, null);
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
      if (outcome === "busy") {
        await rewireRunningApp({});
        await finishStartup();
        assert.deepEqual(await hook().enterRetained(entry), ok);
        await waitFor(() => collaborationSnapshot().relay.firstSyncDone, "The retained editor access did not sync");
        assert.equal(retainedSharingControls()?.accountEditor, true);
        assert.match(document.getElementById("shared-pill")?.getAttribute("aria-label") ?? "", /Editor.*Connected/);
      }
    }
    assert.deepEqual(await hook().leave(), ok);
  });
}

for (const order of ["before", "after"] as const) {
  test(`account access recovery completes when a sharing check ends ${order} the exchange`, { timeout: 15_000 }, async t => {
    const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
    t.after(async () => { await hook().leave(); });
    const waitFor = waiter(t, 4_000);
    const kit = serverHarness(t, 10_000);
    const deployment = `account-recovery-check-${order}`;
    const run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: deployment });
    const port = await run.port();
    const origin = `http://127.0.0.1:${port}`;
    const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
    assert.ok(owner && guest);
    const { code } = await run.account("Test account");
    const request = globalThis.fetch;
    const signedIn = createBrowserRelayAccount({ request: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("Origin", ORIGIN);
      return request(input, { ...init, headers });
    } });
    assert.equal((await signedIn(origin, deployment, ["enrol", code, "Browser"])).kind, "signed-in");
    const finishExchange = eventResult<undefined>(), finishCheck = eventResult<undefined>();
    let exchanges = 0, checks = 0;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === `${origin}/api/scripts/${scriptId}/account-credential`) {
        exchanges++;
        await finishExchange.promise;
        return Response.json({ id: guest.id, token: guest.token, level: "editor" }, { status: 201 });
      }
      if (url.endsWith("/permissions")) {
        const reply = await request(input, init);
        checks++;
        await finishCheck.promise;
        return reply;
      }
      return request(input, init);
    });
    const entry = { deployment, script: scriptId, relayUrl: `ws://127.0.0.1:${port}` };
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token: owner.token, accountLevel: "owner" } }), ok);
    await waitFor(() => collaborationSnapshot().relay.firstSyncDone, "The initial access did not sync");
    const checked = retainedSharingControls()?.manage("check-naming");
    await waitFor(() => checks > 0, "The sharing check did not start");
    assert.equal((await run.owner(`invitations/${owner.id}`, { method: "DELETE" })).status, 204);
    await waitFor(() => exchanges > 0, "The access exchange did not start");
    if (order === "before") {
      finishCheck.resolve(undefined);
      await checked;
      finishExchange.resolve(undefined);
    } else {
      finishExchange.resolve(undefined);
      await delay(100);
      finishCheck.resolve(undefined);
      await checked;
    }
    await waitFor(() => retainedSharingControls()?.accountEditor && collaborationSnapshot().relay.firstSyncDone, "The new access did not sync");
    assert.equal(collaborationSnapshot().refusal, null);
    assert.deepEqual(await hook().leave(), ok);
  });
}

for (const when of ["connected", "closed"] as const) {
  test(`an account editor changed to viewer while ${when} keeps a read-only copy that reopens`, { timeout: 20_000 }, async t => {
    const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
    t.after(async () => { await hook().leave(); });
    const waitFor = waiter(t, 6_000);
    const kit = serverHarness(t, 15_000);
    const deployment = `account-demotion-${when}`;
    const run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: deployment });
    const port = await run.port();
    const origin = `http://127.0.0.1:${port}`;
    const { scriptId } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
    const { accountId, code } = await run.account("Test account");
    const request = globalThis.fetch;
    const withOrigin = (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      headers.set("Origin", ORIGIN);
      return request(input, { ...init, headers });
    };
    const signedIn = createBrowserRelayAccount({ request: withOrigin });
    assert.equal((await signedIn(origin, deployment, ["enrol", code, "Browser"])).kind, "signed-in");
    const role = async (level: "editor" | "viewer") => assert.equal((await run.owner(`scripts/${scriptId}/sharing-people`,
      { method: "PATCH", body: JSON.stringify(["member", accountId, level]) })).status, 200);
    await role("editor");
    const previous = await signedIn(origin, deployment, ["exchange", scriptId]);
    assert.equal(previous.kind, "credential");
    kit.redact(previous.token);
    const finishExchange = eventResult<undefined>();
    let exchanges = 0, answered = 0;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== `${origin}/api/scripts/${scriptId}/account-credential`) return request(input, init);
      exchanges++;
      await finishExchange.promise;
      const reply = await withOrigin(input, init);
      answered++;
      return reply;
    });
    const entry = { deployment, script: scriptId, relayUrl: `ws://127.0.0.1:${port}` };
    const narration = () => document.querySelector<HTMLElement>('#rows .cell-editable[data-field="audioText"]');
    function type(data: string) {
      const cell = narration();
      assert.ok(cell);
      cell.focus();
      setCellSelection(cell, 0);
      cell.dispatchEvent(new window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data }));
    }
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation: { token: previous.token, accountLevel: "editor" } }), ok);
    await waitFor(() => collaborationSnapshot().relay.firstSyncDone, "The editor access did not sync");

    if (when === "closed") await rewireRunningApp({});
    await role("viewer");
    if (when === "closed") {
      await finishStartup();
      assert.deepEqual(await hook().enterRetained(entry), ok);
    }
    await waitFor(() => exchanges > 0, "The access exchange did not start");
    type("Unsent ");
    assert.match(narration()?.textContent ?? "", /^Unsent /);
    finishExchange.resolve(undefined);

    async function assertReadOnly(message: string) {
      await waitFor(() => retainedSharingControls()?.role === "viewer" && collaborationSnapshot().relay.connected
        && collaborationSnapshot().relay.firstSyncDone, message);
      assert.equal(collaborationSnapshot().refusal, null);
      assert.equal(document.getElementById("collab-access-banner")?.hidden, true);
      assert.match(narration()?.textContent ?? "", /^Unsent /);
      assert.equal(retainedSharingControls()?.localOnlyEdits, true);
      type("Refused ");
      assert.doesNotMatch(narration()?.textContent ?? "", /Refused/);
      await waitFor(() => !collaborationSnapshot().localPending && collaborationSnapshot().pictures.checking === 0, message);
      const status = sharedSaveStatus(collaborationSnapshot());
      assert.equal(status.label, "Not sent · local work kept");
      assert.match(status.title, /not sent and are only on this device/);
    }
    await assertReadOnly("The viewer access did not open");

    await rewireRunningApp({});
    await finishStartup();
    assert.deepEqual(await hook().enterRetained(entry), ok);
    await assertReadOnly("The viewer copy did not reopen");
    // why: a reopened viewer copy asks once, because its record does not say whether a link or an account gave it
    await waitFor(() => answered === 2, "The reopened viewer copy did not ask for its access");
    assert.equal(exchanges, 2);

    await role("editor");
    await waitFor(() => exchanges === 3 && document.querySelector("#toast-host .toast.is-sticky")?.textContent === reopenMessage,
      "The reopen notice did not appear");
    const waiting = sharedSaveStatus(collaborationSnapshot());
    assert.doesNotMatch(waiting.title, /Editing continues/);
    assert.equal(waiting.label, "Not sent · local work kept");
    await rewireRunningApp({});
    await finishStartup();
    assert.deepEqual(await hook().enterRetained(entry), ok);
    await waitFor(() => collaborationSnapshot().relay.serverSaved, "The kept edit was not sent after editor access returned");
    assert.match(narration()?.textContent ?? "", /^Unsent /);
    assert.deepEqual(await hook().leave(), ok);
  });
}
