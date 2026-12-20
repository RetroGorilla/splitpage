import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { IDBFactory } from "fake-indexeddb";
import {
  createBrowserNativeLocalStore, createBrowserShareJournal, readBrowserRelayAccount
} from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { createBrowserOwnerSharing } from "../../../../src/adapters/collab/native/browser-owner-sharing.ts";
import { createBrowserShares } from "../../../../src/adapters/collab/native/browser-share.ts";
import type { BrowserSharePorts } from "../../../../src/adapters/collab/native/browser-share.ts";
import { createShareAttempt } from "../../../../src/application/collaboration/share.ts";
import { shareHostIdentity } from "../../../../src/application/collaboration/share-host.ts";
import type { ShareHost } from "../../../../src/application/collaboration/share-host.ts";
import { createOperations } from "../../../../src/application/session/operation.ts";
import { enterSharedDocument } from "../../../../src/core/migrate.ts";
import { seedRelaySession } from "./relay-harness.ts";
import { contentHash, ORIGIN, serverHarness } from "./server-harness.ts";
import { STORE_OPTIONS } from "./local-store-fixture.ts";
import { idbResult } from "./indexeddb-fixture.ts";

const DEPLOYMENT = "local";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  let arrived!: () => void;
  const reached = new Promise<void>(resolve => { arrived = resolve; });
  return { opened, open, reached, arrived };
}

async function browserFixture(t: TestContext) {
  const relay = serverHarness(t);
  const run = relay.launch({ SPLITPAGE_DEPLOYMENT_ID: DEPLOYMENT });
  const port = await run.port();
  const origin = `http://127.0.0.1:${port}`;
  const factory = new IDBFactory();
  const key = `${origin}/${DEPLOYMENT}`;
  const accountStore = async <T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await idbResult(Object.assign(factory.open("splitpage-relay-accounts", 1), {
      onupgradeneeded(this: IDBOpenDBRequest) { this.result.createObjectStore("credentials"); }
    }));
    try { return await idbResult(action(db.transaction("credentials", mode).objectStore("credentials"))); }
    finally { db.close(); }
  };
  async function enrol(displayName: string) {
    const account = await run.owner("accounts", { method: "POST", body: JSON.stringify({ displayName }) });
    assert.equal(account.status, 201);
    const { accountId } = await account.json() as { accountId: string };
    const mint = await run.owner(`accounts/${accountId}/enrolments`, { method: "POST" });
    const { code } = await mint.json() as { code: string };
    relay.redact(code);
    const response = await run.owner("accounts/enrol", { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ code }) }, null);
    assert.equal(response.status, 201);
    const record = await response.json() as { accountId: string; deviceId: string; displayName: string; token: string };
    relay.redact(record.token);
    return record;
  }
  const signIn = (record: Awaited<ReturnType<typeof enrol>>) => accountStore("readwrite", store => store.put(record, key));
  const signOut = () => accountStore("readwrite", store => store.delete(key));
  const grant = (accountId: string, canHost: boolean, maxScripts: number | null) =>
    run.owner(`accounts/${accountId}/hosting`, { method: "PATCH", body: JSON.stringify({ canHost, maxScripts }) });
  const posts: { id: string; status: number; scriptId?: string }[] = [];
  const deletes: { id: string; status: number; bearer: string }[] = [];
  let replyGate: ReturnType<typeof gate> | undefined;
  let loseReply = false;
  let failDelete = false;
  const request: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", ORIGIN);
    if (init?.method === "DELETE" && failDelete) {
      failDelete = false;
      throw new TypeError("Abandon request lost");
    }
    const response = await fetch(input, { ...init, headers });
    const url = new URL(String(input));
    if (init?.method === "POST" && url.pathname === "/api/scripts") {
      const body = response.ok ? await response.clone().json() as { scriptId: string; owner?: { token: string }; guest?: { token: string } } : undefined;
      relay.redact(body?.owner?.token, body?.guest?.token);
      posts.push({ id: headers.get("Idempotency-Key") ?? "", status: response.status, ...(body && { scriptId: body.scriptId }) });
      const pending = replyGate;
      if (pending) {
        replyGate = undefined;
        pending.arrived();
        await pending.opened;
      }
      if (loseReply) {
        loseReply = false;
        await response.body?.cancel();
        throw new TypeError("Reply lost");
      }
    } else if (init?.method === "DELETE") {
      deletes.push({ id: url.pathname.split("/").at(-1) ?? "", status: response.status, bearer: headers.get("Authorization") ?? "" });
    }
    return response;
  };
  const erased: string[] = [];
  const replicaStore = (manage = false) => createBrowserNativeLocalStore({
    indexedDB: factory, locks: navigator.locks, ...(manage && { manage: createBrowserOwnerSharing(request) })
  });
  const ports = (locks?: Pick<LockManager, "request">): BrowserSharePorts => ({
    account: name => readBrowserRelayAccount(name, factory),
    journal: createBrowserShareJournal(factory),
    async eraseReplica(name) { erased.push(name); return (await replicaStore().delete(name)).kind === "stored"; },
    request, ...(locks && { locks })
  });
  const journal = createBrowserShareJournal(factory);
  const scripts = async () => (await run.owner("scripts")).json() as Promise<{ id: string; status: string }[]>;
  const statusOf = async (scriptId: string | undefined) => (await scripts()).find(script => script.id === scriptId)?.status;

  function page(locks?: Pick<LockManager, "request">) {
    const shares = createBrowserShares(ports(locks));
    let host: ShareHost | null = null;
    const source = seedRelaySession();
    t.after(() => source.close());
    let generation = 0;
    const entered: { scriptId: string; owner: string; guest: string }[] = [];
    const operations = createOperations({
      session: { epoch: () => 1, generation: () => generation },
      document: { id: () => source.document().docId },
      destination: { identity: () => "browser", generation: () => 0 }
    });
    const workflow = createShareAttempt({
      operations, generation: () => generation, current: () => enterSharedDocument(source.document()),
      hold: () => () => {}, snapshot: () => source.encodeState(), hash: async bytes => contentHash(bytes), newId: randomUUID,
      relay: shares.relay(() => host), identity: () => shareHostIdentity(host),
      link: created => `${created.address}/?join=${created.scriptId}#${created.guest}`,
      async enter(created, _bytes, _owns, _release, complete) {
        const copy = await replicaStore().open(`${created.deployment}/${created.scriptId}`, STORE_OPTIONS);
        assert.equal(copy.kind, "opened");
        await copy.membership?.join({ token: created.owner, role: "owner", guestLinkToken: created.guest,
          ...(created.passwordRequired && { linkPasswordRequired: true }) });
        copy.session.close();
        await copy.closed;
        entered.push({ scriptId: created.scriptId, owner: created.owner, guest: created.guest });
        return complete();
      }
    });
    return {
      shares, entered,
      async refresh() { host = await shares.check({ address: origin, deployment: DEPLOYMENT }); return host; },
      share: (password?: string, signal = new AbortController().signal) => workflow.share(origin, signal, () => {}, password),
      edit() { generation++; }
    };
  }
  return {
    relay, run, origin, factory, enrol, signIn, signOut, grant, posts, deletes, erased, journal, page, ports, replicaStore,
    scripts, statusOf, request,
    pauseReply() { const pending = replyGate = gate(); return pending; },
    loseNextReply() { loseReply = true; },
    failNextAbandon() { failDelete = true; }
  };
}

test("the relay confirms the browser account's hosting grant before sharing is offered", async t => {
  const f = await browserFixture(t);
  const tab = f.page();
  assert.equal(await tab.refresh(), null, "signed out");
  assert.deepEqual((await f.factory.databases()).map(db => db.name), [], "a signed-out check creates no storage");
  const account = await f.enrol("Browser host");
  await f.signIn(account);
  assert.equal(await tab.refresh(), null, "no grant");
  assert.equal((await f.grant(account.accountId, true, 2)).status, 204);
  assert.deepEqual(await tab.refresh(), { origin: f.origin, deployment: DEPLOYMENT, accountId: account.accountId, deviceId: account.deviceId });
  assert.equal((await f.grant(account.accountId, false, null)).status, 204);
  assert.equal(await tab.refresh(), null, "grant removed");
  const other = await f.enrol("Other account");
  assert.equal((await f.grant(other.accountId, true, 1)).status, 204);
  const hosting = (accountId: string, token: string) => f.run.owner(`accounts/${accountId}/hosting`, { headers: { Origin: ORIGIN } }, token);
  assert.equal((await hosting(account.accountId, other.token)).status, 403, "a device reads only its own account's grant");
  assert.equal((await hosting(other.accountId, other.token)).status, 200);
  assert.equal((await f.run.owner(`accounts/${other.accountId}/hosting`)).status, 403, "the operator secret is not a device");
  assert.deepEqual((await f.factory.databases()).map(db => db.name), ["splitpage-relay-accounts"]);
});

test("account and creation preflights allow only each endpoint's browser method and headers", async t => {
  const f = await browserFixture(t);
  const account = await f.enrol("Preflight");
  assert.equal((await f.grant(account.accountId, true, 1)).status, 204);
  const preflight = (path: string, method: string, origin = ORIGIN) => fetch(`${f.origin}${path}`, {
    method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method }
  });
  const allowed = async (path: string, method: string) => {
    const response = await preflight(path, method);
    assert.equal(response.status, 204, `${method} ${path}`);
    assert.equal(response.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal(response.headers.get("access-control-allow-methods"), method);
    return response.headers.get("access-control-allow-headers");
  };
  const refused = async (path: string, method: string, origin?: string) => {
    const response = await preflight(path, method, origin);
    assert.equal(response.status, 403, `${method} ${path}`);
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  };
  const id = account.accountId;
  assert.equal(await allowed("/api/accounts/enrol", "POST"), "Authorization, Content-Type");
  await allowed(`/api/accounts/${id}/hosting`, "GET");
  await allowed(`/api/accounts/${id}/devices`, "GET");
  await allowed(`/api/accounts/${id}/enrolments`, "POST");
  await allowed(`/api/accounts/${id}/devices/${account.deviceId}/rotate`, "POST");
  await allowed(`/api/accounts/${id}/devices/${account.deviceId}`, "DELETE");
  await allowed("/api/scripts/script/account-credential", "POST");
  for (const [path, method] of [["/api/accounts", "GET"], ["/api/accounts", "POST"], [`/api/accounts/${id}`, "PATCH"],
    [`/api/accounts/${id}/hosting`, "PATCH"], ["/api/accounts/enrol", "DELETE"], ["/api/scripts", "DELETE"], ["/api/creations/x", "POST"]]) {
    await refused(path ?? "", method ?? "");
  }
  assert.equal(await allowed("/api/scripts", "POST"), "Authorization, Content-Type, Idempotency-Key, Splitpage-Content-SHA256");
  assert.equal(await allowed("/api/creations/abc", "DELETE"), "Authorization");
  await refused("/api/scripts", "POST", "https://elsewhere.example");
  const bytes = new Uint8Array(f.relay.seed());
  const create = (token: string, origin?: string) => fetch(`${f.origin}/api/scripts`, {
    method: "POST", body: bytes, headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": randomUUID(),
      "Splitpage-Content-SHA256": contentHash(bytes), ...(origin && { Origin: origin }) }
  });
  const hosted = await create(account.token, ORIGIN);
  assert.equal(hosted.status, 200);
  assert.equal(hosted.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(hosted.headers.get("access-control-expose-headers"), "Splitpage-Deployment");
  assert.equal(hosted.headers.get("splitpage-deployment"), DEPLOYMENT);
  const { owner, guest } = await hosted.json() as { owner: { token: string }; guest: { token: string } };
  f.relay.redact(owner.token, guest.token);
  const operator = await f.run.owner("scripts", { method: "POST", body: bytes, headers: { Origin: ORIGIN,
    "Idempotency-Key": randomUUID(), "Splitpage-Content-SHA256": contentHash(bytes) } });
  assert.equal(operator.status, 403, "the management secret stays out of browser requests");
  assert.equal(operator.headers.get("access-control-allow-origin"), null);
  const quota = await create(account.token, ORIGIN);
  assert.equal(quota.status, 409);
  assert.deepEqual(await quota.json(), { reason: "script-limit" });
});

test("each owner route a browser owner calls answers preflight and the request for allowlisted origins only", async t => {
  const f = await browserFixture(t);
  const account = await f.enrol("Cross-origin owner");
  assert.equal((await f.grant(account.accountId, true, 1)).status, 204);
  const bytes = new Uint8Array(f.relay.seed());
  const hosted = await fetch(`${f.origin}/api/scripts`, {
    method: "POST", body: bytes, headers: { Authorization: `Bearer ${account.token}`, Origin: ORIGIN,
      "Idempotency-Key": randomUUID(), "Splitpage-Content-SHA256": contentHash(bytes) }
  });
  assert.equal(hosted.status, 200);
  const { scriptId, owner, guest } = await hosted.json() as { scriptId: string; owner: { token: string }; guest: { token: string } };
  f.relay.redact(owner.token, guest.token);
  const elsewhere = "https://elsewhere.example";
  const call = (suffix: string, method: string, origin: string, token?: string, body?: unknown) =>
    f.run.owner(`scripts/${scriptId}${suffix}`, {
      method, headers: { Origin: origin, ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) })
    }, token);
  const preflight = (suffix: string, method: string, origin: string) => fetch(`${f.origin}/api/scripts/${scriptId}${suffix}`, {
    method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method,
      "Access-Control-Request-Headers": "authorization,content-type" }
  });
  const link = ["HEAD", "GET", "PUT"];
  const routes: { suffix: string; methods: string[]; method: string; token: string; body?: unknown; status: number; operator?: number }[] = [
    { suffix: "/password", methods: ["GET", "PUT"], method: "GET", token: owner.token, status: 200 },
    { suffix: "/password", methods: ["GET", "PUT"], method: "PUT", token: owner.token, body: { password: "Owner password" }, status: 204 },
    { suffix: "/permissions", methods: ["GET", "PUT"], method: "GET", token: owner.token, status: 200 },
    { suffix: "/permissions", methods: ["GET", "PUT"], method: "PUT", token: owner.token, body: { editorsCanName: true }, status: 204 },
    { suffix: "/link", methods: link, method: "HEAD", token: guest.token, status: 428 },
    { suffix: "/link", methods: link, method: "GET", token: owner.token, status: 200, operator: 403 },
    { suffix: "/link", methods: link, method: "PUT", token: owner.token, body: { token: guest.token }, status: 204 },
    { suffix: "/reset", methods: ["POST"], method: "POST", token: owner.token, status: 200 },
    { suffix: "", methods: ["DELETE"], method: "DELETE", token: owner.token, status: 204 }
  ];
  for (const route of routes) {
    const label = `${route.method} ${route.suffix || "/"}`;
    const anonymous = await f.run.owner(`scripts/${scriptId}${route.suffix}`, { method: "OPTIONS" }, null);
    assert.equal(anonymous.status, 401, `${label}: OPTIONS without Origin or credentials keeps its answer`);
    const managed = await f.run.owner(`scripts/${scriptId}${route.suffix}`, { method: "OPTIONS" });
    assert.equal(managed.status, 404, `${label}: OPTIONS without Origin from the operator keeps its answer`);
    for (const response of [anonymous, managed]) assert.equal(response.headers.get("access-control-allow-origin"), null, label);
    const allowed = await preflight(route.suffix, route.method, ORIGIN);
    assert.equal(allowed.status, 204, label);
    assert.equal(allowed.headers.get("access-control-allow-origin"), ORIGIN, label);
    assert.equal(allowed.headers.get("access-control-allow-methods"), route.methods.join(", "), label);
    assert.equal(allowed.headers.get("access-control-allow-headers"), "Authorization, Content-Type", label);
    for (const refused of [await preflight(route.suffix, route.method, elsewhere), await preflight(route.suffix, "PATCH", ORIGIN)]) {
      assert.equal(refused.status, 403, label);
      assert.equal(refused.headers.get("access-control-allow-origin"), null, label);
    }
    if (route.method === "GET" || route.method === "HEAD") {
      const stranger = await call(route.suffix, route.method, elsewhere, route.token);
      assert.equal(stranger.headers.get("access-control-allow-origin"), null, `${label} from a non-allowlisted origin`);
    }
    if (route.method === "GET") {
      const operator = await call(route.suffix, route.method, ORIGIN);
      assert.equal(operator.status, route.operator ?? 200, `${label} with the management secret`);
      assert.equal(operator.headers.get("access-control-allow-origin"), null, `${label} with the management secret`);
    }
    const browser = await call(route.suffix, route.method, ORIGIN, route.token, route.body);
    assert.equal(browser.status, route.status, label);
    assert.equal(browser.headers.get("access-control-allow-origin"), ORIGIN, label);
    if (route.method === "HEAD") {
      assert.equal(browser.headers.get("access-control-expose-headers"), "Splitpage-Deployment");
      assert.equal(browser.headers.get("splitpage-deployment"), DEPLOYMENT);
    }
    if (route.suffix === "/reset") f.relay.redact(((await browser.json()) as { token: string }).token);
  }
  for (const method of ["GET", "POST"]) {
    const response = await preflight("/invitations", method, ORIGIN);
    assert.equal(response.headers.get("access-control-allow-origin"), null, `${method} /invitations stays operator only`);
  }
  for (const [path, method] of [["/api/scripts", "GET"], ["/api/purge", "POST"], ["/api/invitations/abc", "DELETE"]]) {
    const response = await fetch(`${f.origin}${path}`, { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": method ?? "" } });
    assert.equal(response.headers.get("access-control-allow-origin"), null, `${method} ${path} stays operator only`);
  }
});

test("a signed-in browser shares, stores only the owner credential and manages the script as owner", async t => {
  const f = await browserFixture(t);
  const account = await f.enrol("Browser owner");
  await f.signIn(account);
  const tab = f.page(navigator.locks);
  assert.equal((await f.grant(account.accountId, true, 0)).status, 204);
  assert.ok(await tab.refresh());
  assert.deepEqual(await tab.share(), { kind: "script-limit" });
  assert.deepEqual(await f.journal.list(), [], "a refused upload leaves nothing to clean up");
  assert.equal((await f.grant(account.accountId, true, 1)).status, 204);
  const shared = await tab.share("Link password");
  assert.equal(shared.kind, "shared");
  const [entered] = tab.entered;
  assert.ok(entered);
  assert.equal(shared.kind === "shared" && shared.link, `${f.origin}/?join=${entered.scriptId}#${entered.guest}`);
  assert.deepEqual(await f.journal.list(), [], "completion clears the pending share");
  const name = `${DEPLOYMENT}/${entered.scriptId}`;
  const copy = await f.replicaStore(true).open(name, STORE_OPTIONS);
  assert.equal(copy.kind, "opened");
  try {
    assert.deepEqual(await copy.membership?.record(), {
      token: entered.owner, role: "owner", guestLinkToken: entered.guest, linkPasswordRequired: true
    });
    const head = (token: string) => fetch(`${f.origin}/api/scripts/${entered.scriptId}/link`, { method: "HEAD", headers: { Authorization: `Bearer ${token}` } });
    assert.equal((await head(entered.owner)).status, 204);
    assert.equal((await head(entered.guest)).status, 428);
    const removed = await copy.membership?.manage?.("remove-password", f.origin);
    assert.equal(removed?.linkPasswordRequired, false);
    assert.equal((await head(entered.guest)).status, 204);
    const reset = await copy.membership?.manage?.("reset", f.origin);
    assert.ok(reset?.guestLinkToken && reset.guestLinkToken !== entered.guest);
    f.relay.redact(reset.guestLinkToken);
    assert.equal((await head(entered.guest)).status, 403);
    assert.deepEqual(await copy.membership?.record(), reset, "owner changes persist in the browser membership");
    assert.equal((await copy.membership?.manage?.("allow-naming", f.origin))?.editorsCanName, true);
    await assert.rejects(copy.membership?.manage?.("promote", f.origin) ?? Promise.reject(new Error("no manage")));
    await copy.membership?.manage?.("stop", f.origin);
    assert.equal(await f.statusOf(entered.scriptId), "deleted");
  } finally {
    copy.session.close();
    await copy.closed;
  }
  const db = await idbResult(f.factory.open("splitpage-native-replica-log"));
  try {
    const invitations = await idbResult(db.transaction("invitations").objectStore("invitations").getAll());
    assert.equal(JSON.stringify(invitations).includes(account.token), false, "the device credential never enters membership");
  } finally { db.close(); }
});

test("signing out or switching accounts during the upload abandons the creation with the identity that started it", async t => {
  const f = await browserFixture(t);
  const first = await f.enrol("First account");
  const second = await f.enrol("Second account");
  for (const { accountId } of [first, second]) assert.equal((await f.grant(accountId, true, 2)).status, 204);
  await f.signIn(first);
  const tab = f.page();
  assert.ok(await tab.refresh());

  const signOut = f.pauseReply();
  const outcome = tab.share();
  await signOut.reached;
  await f.signOut();
  signOut.open();
  assert.deepEqual(await outcome, { kind: "account-changed" });
  const [created] = f.posts;
  assert.equal(created?.status, 200);
  assert.equal(await f.statusOf(created?.scriptId), "deleted");
  assert.deepEqual(f.deletes.map(entry => [entry.id, entry.status, entry.bearer]), [[created?.id, 204, `Bearer ${first.token}`]]);
  assert.equal(tab.entered.length, 0);
  assert.deepEqual(await f.journal.list(), []);

  await f.signIn(first);
  assert.ok(await tab.refresh());
  const switched = f.pauseReply();
  const switching = tab.share();
  await switched.reached;
  await f.signIn(second);
  switched.open();
  assert.deepEqual(await switching, { kind: "account-changed" });
  assert.equal(await f.statusOf(f.posts.at(-1)?.scriptId), "deleted");
  assert.equal(f.deletes.at(-1)?.bearer, `Bearer ${first.token}`);

  assert.deepEqual(await tab.refresh(), { origin: f.origin, deployment: DEPLOYMENT, accountId: second.accountId, deviceId: second.deviceId });
  await f.signIn(first);
  assert.deepEqual(await tab.share(), { kind: "account-changed" }, "a stale host is refused before any upload");
  assert.equal(f.posts.length, 2);
  await f.signIn(second);
  const shared = await tab.share();
  assert.equal(shared.kind, "shared");
  assert.equal(f.posts.length, 3);
  assert.notEqual(f.posts[2]?.id, f.posts[1]?.id, "a new identity uses a new creation id");
  assert.equal(await f.statusOf(f.posts[2]?.scriptId), "active");
});

test("losing the grant before the upload refuses it and leaves no creation behind", async t => {
  const f = await browserFixture(t);
  const account = await f.enrol("Grant lost");
  assert.equal((await f.grant(account.accountId, true, 1)).status, 204);
  await f.signIn(account);
  const tab = f.page();
  assert.ok(await tab.refresh());
  assert.equal((await f.grant(account.accountId, false, null)).status, 204);
  assert.deepEqual(await tab.share(), { kind: "not-allowed" });
  assert.deepEqual(f.posts.map(post => post.status), [403]);
  assert.deepEqual(await f.journal.list(), []);
  assert.equal(await tab.refresh(), null);
});

test("a lost reply retries the same creation, and a reload before completion abandons it", async t => {
  const f = await browserFixture(t);
  const account = await f.enrol("Lost reply");
  assert.equal((await f.grant(account.accountId, true, 1)).status, 204);
  await f.signIn(account);
  const tab = f.page();
  assert.ok(await tab.refresh());
  f.loseNextReply();
  assert.deepEqual(await tab.share(), { kind: "unreachable" });
  const shared = await tab.share();
  assert.equal(shared.kind, "shared");
  assert.deepEqual(f.posts.map(post => post.status), [200, 200]);
  assert.equal(f.posts[0]?.id, f.posts[1]?.id);
  assert.equal(f.posts[0]?.scriptId, f.posts[1]?.scriptId, "the retry recovers the script created before the reply was lost");

  assert.equal((await f.grant(account.accountId, true, 2)).status, 204);
  const crashed = f.page(navigator.locks);
  assert.ok(await crashed.refresh());
  const paused = f.pauseReply();
  const abandoned = crashed.share();
  await paused.reached;
  const live = f.page(navigator.locks);
  await live.shares.recover();
  assert.equal(f.deletes.length, 0, "an entry whose tab still holds its lock is left alone");
  paused.open();
  assert.equal((await abandoned).kind, "shared");

  assert.equal((await f.grant(account.accountId, true, 3)).status, 204);
  const reloading = f.page();
  assert.ok(await reloading.refresh());
  const stalled = f.pauseReply();
  const lost = reloading.share();
  await stalled.reached;
  const [pending] = await f.journal.list() as { creationId: string; replica?: string }[];
  assert.ok(pending && !pending.replica);
  const lostScript = f.posts.at(-1)?.scriptId;
  f.failNextAbandon();
  await f.page(navigator.locks).shares.recover();
  assert.notEqual(await f.statusOf(lostScript), "deleted", "the abandon request was lost");
  assert.equal(f.deletes.length, 0);
  assert.deepEqual((await f.journal.list() as { abandoning?: true }[]).map(entry => entry.abandoning), [true],
    "a failed abandon stays queued for a later start");
  const reloaded = f.page(navigator.locks);
  await reloaded.shares.recover();
  assert.equal(await f.statusOf(lostScript), "deleted");
  assert.deepEqual(f.deletes.map(entry => entry.status), [204]);
  assert.deepEqual(await f.journal.list(), []);
  stalled.open();
  await lost;
  const next = f.page();
  assert.ok(await next.refresh());
  assert.equal((await next.share()).kind, "shared", "the abandoned script no longer holds one of the three hosting slots");

  await f.signOut();
  await f.journal.put("orphan", {
    creationId: "orphan", contentHash: "a".repeat(64), origin: f.origin, deployment: DEPLOYMENT,
    accountId: account.accountId, deviceId: account.deviceId, replica: `${DEPLOYMENT}/orphan`
  });
  await f.page(navigator.locks).shares.recover();
  assert.deepEqual(f.erased.at(-1), `${DEPLOYMENT}/orphan`);
  assert.deepEqual(await f.journal.list(), [{
    creationId: "orphan", contentHash: "a".repeat(64), origin: f.origin, deployment: DEPLOYMENT,
    accountId: account.accountId, deviceId: account.deviceId, replica: `${DEPLOYMENT}/orphan`, abandoning: true
  }], "cleanup waits for the creating account");
  await f.signIn(account);
  await f.page(navigator.locks).shares.recover();
  assert.deepEqual(f.deletes.at(-1)?.status, 404);
  assert.deepEqual(await f.journal.list(), []);
});
