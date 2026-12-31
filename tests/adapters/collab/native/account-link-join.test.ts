import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { bootApp, closeApp, rewireRunningApp } from "../../../../src/test/_app-boot.mjs";
import { createBrowserRelayAccount } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { collaborationSnapshot } from "../../../../src/bootstrap/wiring/collaboration-owner.ts";
import { finishStartup, sharedHook as hook } from "./shared-hook.ts";
import { idbResult } from "./indexeddb-fixture.ts";
import { DB_NAME } from "./local-store-fixture.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";
import type { NativeMembershipRecord } from "../../../../shared/native-replica.d.ts";

const ok = { ok: true };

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

for (const outcome of ["editor", "viewer", "owner", "signed out", "older relay", "unreachable", "removed before",
  "viewer member with an editor link", "ownership installed meanwhile"] as const) {
  test(`opening a script by link while signed in: ${outcome}`, { timeout: 20_000 }, async t => {
    const { retainedSharingControls } = await import("../../../../src/bootstrap/wiring/retained-shared-script.ts");
    t.after(async () => { await hook().leave(); });
    async function waitFor(check: () => unknown, message: string) {
      const signal = AbortSignal.any([t.signal, AbortSignal.timeout(6_000)]);
      while (!await check()) {
        await delay(10, undefined, { signal })
          .catch(() => assert.fail(`${message}: ${JSON.stringify(collaborationSnapshot())}`));
      }
    }
    const kit = serverHarness(t, 15_000);
    const deployment = `account-link-join-${outcome.replaceAll(" ", "-")}`;
    const run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: deployment });
    const port = await run.port();
    const origin = `http://127.0.0.1:${port}`;
    const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
    assert.ok(owner && guest);
    const link = outcome === "viewer" ? await run.inviteViewer(scriptId) : outcome === "owner" ? owner : guest;
    const { accountId, code } = await run.account("Test account");

    const request = globalThis.fetch;
    const exchanges: number[] = [];
    let memberships = 0;
    let installing: Promise<string> | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      headers.set("Origin", ORIGIN);
      if (url === `${origin}/api/scripts/${scriptId}/account-credential`) {
        if (outcome === "unreachable") {
          exchanges.push(503);
          return new Response(null, { status: 503 });
        }
        const response = await request(input, { ...init, headers });
        if (response.ok) kit.redact((await response.clone().json() as { token: string }).token);
        exchanges.push(response.status);
        return response;
      }
      if (url === `${origin}/api/scripts/${scriptId}/account-membership`) {
        memberships++;
        if (outcome === "ownership installed meanwhile") {
          const reply = await request(input, { ...init, headers });
          const body: unknown = await reply.json();
          // why: the join must see the old access here and find the owner's when its own turn to install comes
          return Object.assign(new Response(null, { status: 200 }), { json() {
            installing ??= retainedSharingControls()?.ownership?.install(owner.token, "owner");
            return Promise.resolve(body);
          } });
        }
        if (outcome === "older relay") return Response.json({ reason: "not-member" }, { status: 403 });
      }
      return request(input, { ...init, headers });
    });
    const account = createBrowserRelayAccount();
    if (outcome !== "signed out") {
      assert.equal((await account(origin, deployment, ["enrol", code, "Browser"])).kind, "signed-in");
    }

    const member = async (level: "editor" | "viewer" | null) => assert.equal((await run.owner(`scripts/${scriptId}/sharing-people`,
      { method: "PATCH", body: JSON.stringify(["member", accountId, level]) })).status, 200);
    if (outcome === "removed before") {
      await member("editor");
      assert.equal((await account(origin, deployment, ["exchange", scriptId])).kind, "credential");
      await member(null);
      exchanges.length = 0;
    }
    if (outcome === "viewer member with an editor link") await member("viewer");

    async function record() {
      const db = await idbResult(window.indexedDB.open(DB_NAME));
      try {
        const request = db.transaction("invitations").objectStore("invitations").get(`${deployment}/${scriptId}`);
        return await idbResult(request as IDBRequest<NativeMembershipRecord | undefined>);
      } finally { db.close(); }
    }
    const synced = () => collaborationSnapshot().relay.connected && collaborationSnapshot().relay.firstSyncDone;
    const entry = { deployment, script: scriptId, relayUrl: `ws://127.0.0.1:${port}` };
    const invitation = { token: link.token, ...(outcome === "owner" && { accountLevel: "owner" as const }) };
    assert.deepEqual(await hook().enterRetained({ ...entry, invitation }), ok);
    await waitFor(synced, "The link did not sync");

    if (outcome === "editor" || outcome === "viewer") {
      await waitFor(async () => (await record())?.token !== link.token && synced(), "The account's own access was not kept");
      const kept = await record();
      assert.equal(kept?.role, outcome === "viewer" ? "viewer" : "guest");
      assert.equal(kept?.accountEditor, outcome === "viewer" ? undefined : true);
      assert.equal(kept?.guestLinkToken, undefined);
      assert.equal(retainedSharingControls()?.role, outcome === "viewer" ? "viewer" : "guest");
      assert.equal(document.querySelector("#toast-host .toast.is-sticky"), null);
      assert.equal(collaborationSnapshot().refusal, null);
      assert.deepEqual(await account(origin, deployment, ["membership", scriptId]), { kind: "member", level: outcome });

      assert.equal((await run.owner(`invitations/${link.id}`, { method: "DELETE" })).status, 204);
      await rewireRunningApp({});
      await finishStartup();
      assert.deepEqual(await hook().enterRetained(entry), ok);
      await waitFor(synced, "The account's access did not outlive the link");
      assert.equal((await record())?.token === kept?.token, true);

      await member(null);
      await waitFor(() => collaborationSnapshot().refusal === "access-removed", "The removal did not appear");
      await rewireRunningApp({});
      await finishStartup();
      assert.deepEqual(await hook().enterRetained(entry), ok);
      await waitFor(() => collaborationSnapshot().refusal === "access-removed", "The removed member was let back in");
      assert.equal((await account(origin, deployment, ["membership", scriptId])).kind, "not-member");
    } else if (outcome === "ownership installed meanwhile") {
      await waitFor(() => installing, "The membership was not checked");
      assert.equal(await installing, "opened");
      await waitFor(synced, "The owner's access did not sync");
      await delay(100);
      assert.equal(retainedSharingControls()?.role, "owner");
      const kept = await record();
      assert.equal(kept?.role === "owner" && kept.token === owner.token, true);
    } else {
      if (outcome === "older relay") await waitFor(() => memberships > 0, "The membership was not checked");
      if (outcome !== "owner" && outcome !== "signed out") await waitFor(() => exchanges.length > 0, "The exchange was not tried");
      await delay(100);
      assert.equal(exchanges.length, outcome === "owner" || outcome === "signed out" ? 0 : 1);
      assert.equal(retainedSharingControls()?.role, outcome === "owner" ? "owner" : "guest");
      if (outcome === "removed before") {
        assert.equal((await account(origin, deployment, ["membership", scriptId])).kind, "not-member");
      }
      assert.equal((await record())?.token === link.token, true);
      assert.equal(synced(), true);
      assert.equal(collaborationSnapshot().refusal, null);
    }
    assert.deepEqual(await hook().leave(), ok);
  });
}
