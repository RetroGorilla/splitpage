import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { URL } from "node:url";
import { IDBFactory } from "fake-indexeddb";
import * as account from "../../../../shared/relay-account.ts";
import { createBrowserRelayAccount } from "../../../../src/adapters/collab/native/browser-local-store.ts";
import { idbResult } from "./indexeddb-fixture.ts";

const require = createRequire(import.meta.url);
const { createDesktopRelayAccount } = require("../../../../desktop/relay-account-store.ts");
const address = "https://relay.example";
const deployment = "deployment-a";
const enrolment = "ae_" + randomBytes(32).toString("base64url");
const nextCode = "ae_" + randomBytes(32).toString("base64url");
const proof = randomBytes(32).toString("base64url");
const scriptToken = randomBytes(32).toString("base64url");
const metadata = { accountId: "account", deviceId: "device", displayName: "Riley" };
const deviceToken = "ad_" + randomBytes(32).toString("base64url");
const signedIn = { kind: "signed-in", ...metadata };

function relay() {
  const calls = [];
  async function request(address, init) {
    const target = new URL(address);
    const headers = new globalThis.Headers(init.headers);
    calls.push({ url: String(target), method: init.method, headers, body: init.body });
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
    if (target.pathname === "/api/accounts/enrol") {
      assert.deepEqual(JSON.parse(init.body), { code: enrolment, label: "Desk" });
      assert.equal(headers.has("Authorization"), false);
      return globalThis.Response.json({ ...metadata, token: deviceToken, code: enrolment });
    }
    assert.equal(headers.get("Authorization"), `Bearer ${deviceToken}`);
    if (target.pathname === "/api/accounts/account/enrolments") return globalThis.Response.json({ code: nextCode, expiresAt: 100 });
    assert.equal(target.pathname, "/api/scripts/script/account-credential");
    assert.deepEqual(JSON.parse(init.body), { proof });
    return globalThis.Response.json({ id: "invite", token: scriptToken, level: "editor", deviceToken });
  }
  return { request, calls };
}

function browserStore() {
  const factory = new IDBFactory();
  return {
    open: request => createBrowserRelayAccount({ indexedDB: factory, request }),
    async inspect() {
      assert.deepEqual(await factory.databases(), [{ name: "splitpage-relay-accounts", version: 1 }]);
      const db = await idbResult(factory.open("splitpage-relay-accounts"));
      try {
        assert.deepEqual([...db.objectStoreNames], ["credentials"]);
        return await idbResult(db.transaction("credentials").objectStore("credentials").getAll());
      } finally { db.close(); }
    }
  };
}

function desktopStore(t) {
  const directory = mkdtempSync(join(tmpdir(), "splitpage-account-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const key = randomBytes(32);
  const keyStore = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(16);
      const cipher = createCipheriv("aes-256-ctr", key, iv);
      return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final()]);
    },
    decryptString(bytes) {
      const cipher = createDecipheriv("aes-256-ctr", key, bytes.subarray(0, 16));
      return Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]).toString("utf8");
    }
  };
  return {
    open: request => createDesktopRelayAccount(directory, keyStore, account, "splitpage://app", false, request),
    inspect() {
      const secrets = join(directory, "relay-accounts");
      return readdirSync(secrets).map(file => {
        const bytes = readFileSync(join(secrets, file));
        assert.equal(bytes.includes(deviceToken), false);
        return JSON.parse(keyStore.decryptString(bytes));
      });
    },
    withoutKeyStore: request => createDesktopRelayAccount(directory, {
      ...keyStore, getSelectedStorageBackend: () => "basic_text"
    }, account, "splitpage://app", false, request)
  };
}

for (const [name, store] of [["desktop", desktopStore], ["browser", browserStore]]) {
  test(`${name} account store scopes credentials, persists across reopen and releases only safe replies`, async t => {
    const { open, inspect } = store(t);
    const { request, calls } = relay();
    const first = open(request);
    assert.deepEqual(await first(address, deployment, ["status"]), { kind: "signed-out" });
    assert.deepEqual(await first(address, deployment, ["enrol", enrolment, "Desk"]), signedIn);
    assert.deepEqual(await inspect(), [{ ...metadata, token: deviceToken }]);

    const reopened = open(request);
    assert.deepEqual(await reopened(address + "/", deployment, ["status"]), signedIn);
    assert.deepEqual(await reopened(address, "deployment-b", ["status"]), { kind: "signed-out" });
    assert.deepEqual(await reopened("https://other.example", deployment, ["status"]), { kind: "signed-out" });
    assert.deepEqual(await reopened(address, deployment, ["add-device"]), { kind: "enrolment", code: nextCode, expiresAt: 100 });
    assert.deepEqual(await reopened(address, deployment, ["exchange", "script", proof]), {
      kind: "credential", id: "invite", token: scriptToken, level: "editor"
    });
    assert.deepEqual(await reopened(address, "deployment-b", ["enrol", enrolment, "Desk"]), { kind: "failed", reason: "refused" });
    assert.deepEqual(await reopened("http://127.0.0.1", deployment, ["status"]), { kind: "failed", reason: "invalid" });
    assert.deepEqual(await reopened(address + "/steal", deployment, ["status"]), { kind: "failed", reason: "invalid" });
    assert.deepEqual(await reopened(address, deployment, ["exchange", "script", deviceToken]), { kind: "failed", reason: "invalid" });
    assert.deepEqual(await reopened(address, deployment, ["read-token"]), { kind: "failed", reason: "invalid" });
    assert.equal(calls.length, 7);
    assert.ok(calls.filter(call => call.method === "HEAD").every(call => !call.headers.has("Authorization") && !call.body));
    assert.ok(calls.every(call => !call.url.includes(deviceToken) && !call.url.includes(enrolment)));
    if (name === "desktop") assert.ok(calls.every(call => call.headers.get("Origin") === "splitpage://app"));
    assert.deepEqual(await reopened(address, deployment, ["sign-out"]), { kind: "signed-out" });
    assert.deepEqual(await first(address, deployment, ["status"]), { kind: "signed-out" });
    assert.deepEqual(await inspect(), []);
  });
}

test("removing a device deletes only that device, and only an empty success counts", async () => {
  const calls = [];
  let status = 204;
  const client = account.createRelayAccountClient({ read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {} }, {
    parse: value => new URL(value), timeout: () => new globalThis.AbortController().signal,
    async request(target, init) {
      if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
      calls.push([init.method, new URL(target).pathname, new globalThis.Headers(init.headers).get("Authorization"), init.body]);
      return new globalThis.Response(null, { status });
    }
  });
  assert.deepEqual(await client(address, deployment, ["remove-device", "old"]), { kind: "device-removed" });
  assert.deepEqual(calls, [["DELETE", "/api/accounts/account/devices/old", `Bearer ${deviceToken}`, null]]);
  for (const [answer, reason] of [[200, "refused"], [404, "refused"], [401, "revoked"], [403, "revoked"], [503, "unreachable"]]) {
    status = answer;
    assert.deepEqual(await client(address, deployment, ["remove-device", "old"]), { kind: "failed", reason });
  }
  calls.length = 0;
  for (const operation of [["remove-device"], ["remove-device", "../x"], ["remove-device", 5], ["remove-device", "old", "x"]]) {
    assert.deepEqual(await client(address, deployment, operation), { kind: "failed", reason: "invalid" });
  }
  assert.deepEqual(calls, []);
});

test("proofless exchange distinguishes non-members from revoked devices and relay faults", async () => {
  const stored = { ...metadata, token: deviceToken };
  const responses = [
    [() => globalThis.Response.json({ reason: "not-member" }, { status: 403 }), { kind: "not-member" }],
    [() => new globalThis.Response(null, { status: 400 }), { kind: "not-member" }],
    [() => new globalThis.Response(null, { status: 403 }), { kind: "failed", reason: "revoked" }],
    [() => new globalThis.Response(null, { status: 503 }), { kind: "failed", reason: "unreachable" }]
  ];
  for (const [reply, expected] of responses) {
    const invoke = account.createRelayAccountClient({
      read: () => stored, save() {}, erase() {}
    }, {
      parse: URL.parse,
      timeout: () => globalThis.AbortSignal.timeout(1000),
      async request(_url, init) {
        if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
        assert.equal(init.body, "{}");
        return reply();
      }
    });
    assert.deepEqual(await invoke(address, deployment, ["exchange", "script"]), expected);
  }
});

test("deployment identity server errors leave account exchange retryable", async () => {
  for (const status of [500, 503]) {
    const invoke = account.createRelayAccountClient({
      read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {}
    }, {
      parse: URL.parse,
      timeout: () => globalThis.AbortSignal.timeout(1000),
      async request(url, init) {
        assert.equal(String(url), address + "/api/deployment");
        assert.equal(init.method, "HEAD");
        return new globalThis.Response(null, { status });
      }
    });
    assert.deepEqual(await invoke(address, deployment, ["exchange", "script"]), { kind: "failed", reason: "unreachable" });
  }
});

test("account lists offers and checks hosting while keeping the device value in the request", async () => {
  const offer = { id: "offer", scriptId: "script", status: "expired", createdAt: 1, expiresAt: 2,
    from: { accountId: "other", displayName: "Riley" }, to: { accountId: "account", displayName: "Riley" } };
  const invoke = account.createRelayAccountClient({ read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {} }, {
    parse: URL.parse, timeout: () => globalThis.AbortSignal.timeout(1000),
    async request(url, init) {
      if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
      assert.equal(init.headers.Authorization, `Bearer ${deviceToken}`);
      assert.equal(init.method, "GET");
      assert.equal(init.referrerPolicy, "strict-origin");
      if (url === address + "/api/accounts/account/hosting") return globalThis.Response.json({ canHost: true, maxScripts: 3 });
      assert.equal(url, address + "/api/accounts/account/transfer-offers");
      return globalThis.Response.json([{ ...offer, token: deviceToken }]);
    }
  });
  assert.deepEqual(await invoke(address, deployment, ["hosting"]), { kind: "hosting", canHost: true });
  assert.deepEqual(await invoke(address, deployment, ["transfer-offers"]), { kind: "transfer-offers", accountId: "account", offers: [offer] });
});

test("legacy claim sends the proof with the device bearer and preserves hosting and claim refusals", async () => {
  const replies = [[403, "not-hosting"], [403, "hosting-limit"], [409, "claimed"], [201, null]];
  const invoke = account.createRelayAccountClient({ read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {} }, {
    parse: URL.parse, timeout: () => globalThis.AbortSignal.timeout(1000),
    async request(url, init) {
      if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
      assert.equal(url, address + "/api/scripts/script/account-claim");
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, `Bearer ${deviceToken}`);
      assert.deepEqual(JSON.parse(init.body), { proof });
      const [status, reason] = replies.shift();
      return globalThis.Response.json(reason ? { reason } : { id: "owner", level: "owner", token: scriptToken }, { status });
    }
  });
  assert.deepEqual(await invoke(address, deployment, ["claim", "script"]), { kind: "failed", reason: "invalid" });
  for (const reason of ["not-hosting", "hosting-limit", "claimed"]) {
    assert.deepEqual(await invoke(address, deployment, ["claim", "script", proof]), { kind: "ownership-refused", reason });
  }
  assert.deepEqual(await invoke(address, deployment, ["claim", "script", proof]), { kind: "credential", id: "owner", level: "owner", token: scriptToken });
});

test("recipient decisions use the signed-in account and preserve the relay’s acceptance and refusal outcomes", async () => {
  const refused = ["not-hosting", "hosting-limit", "accepted", "declined", "cancelled", "replaced", "expired", "revoked"];
  const replies = refused.map((reason, index) => globalThis.Response.json({ reason }, { status: index < 2 ? 403 : 409 }));
  replies.push(globalThis.Response.json({ scriptId: "script", id: "owner", token: scriptToken, level: "owner" }, { status: 201 }),
    new globalThis.Response(null, { status: 204 }), new globalThis.Response(null, { status: 404 }));
  const invoke = account.createRelayAccountClient({ read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {} }, {
    parse: URL.parse, timeout: () => globalThis.AbortSignal.timeout(1000),
    async request(url, init) {
      if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
      assert.equal(url, address + "/api/accounts/account/transfer-offers/offer/" + (replies.length > 2 ? "accept" : "decline"));
      assert.equal(init.method, "POST");
      assert.equal(init.body, null);
      assert.equal(init.headers.Authorization, `Bearer ${deviceToken}`);
      return replies.shift();
    }
  });
  assert.deepEqual(await invoke(address, deployment, ["accept-transfer", "offer", "former-login"]), { kind: "failed", reason: "refused" });
  for (const reason of refused) {
    assert.deepEqual(await invoke(address, deployment, ["accept-transfer", "offer", "account"]), { kind: "ownership-refused", reason });
  }
  assert.deepEqual(await invoke(address, deployment, ["accept-transfer", "offer", "account"]), { kind: "transfer-accepted", scriptId: "script", token: scriptToken });
  assert.deepEqual(await invoke(address, deployment, ["decline-transfer", "offer", "account"]), { kind: "transfer-declined" });
  assert.deepEqual(await invoke(address, deployment, ["decline-transfer", "offer", "account"]), { kind: "ownership-refused", reason: "unavailable" });
});

test("desktop refuses the plaintext keystore before consuming a code", async t => {
  const { withoutKeyStore } = desktopStore(t);
  const { request, calls } = relay();
  const run = withoutKeyStore(request);
  assert.deepEqual(await run(address, deployment, ["enrol", enrolment, "Desk"]), { kind: "failed", reason: "storage" });
  assert.deepEqual(calls, []);
});

test("leaving a script tells a member who left from an owner, an older relay and a refused device", async () => {
  const failed = reason => ({ kind: "failed", reason });
  for (const [status, expected] of [[204, { kind: "left" }], [409, failed("refused")], [404, failed("refused")], [200, failed("refused")],
    [401, failed("revoked")], [403, failed("revoked")], [503, failed("unreachable")]]) {
    const client = account.createRelayAccountClient({ read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {} }, {
      parse: value => new URL(value), timeout: () => globalThis.AbortSignal.timeout(1000),
      async request(target, init) {
        if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
        assert.deepEqual([target, init.method, init.headers.Authorization], [address + "/api/accounts/account/scripts/script", "DELETE", `Bearer ${deviceToken}`]);
        return new globalThis.Response(null, { status });
      }
    });
    assert.deepEqual(await client(address, deployment, ["leave", "script"]), expected, String(status));
    for (const invalid of [["leave"], ["leave", "a/b"], ["leave", "script", deviceToken]]) {
      assert.deepEqual(await client(address, deployment, invalid), failed("invalid"));
    }
  }
});

test("a script list accepts only well-formed rows and tells an older relay from a refused device", async () => {
  const row = { scriptId: "script", title: "Pilot", level: "viewer", editedAt: null };
  const json = body => globalThis.Response.json(body);
  const refused = { kind: "failed", reason: "refused" }, revoked = { kind: "failed", reason: "revoked" };
  const cases = [
    [() => json([row, { ...row, scriptId: "other", title: "x".repeat(400), level: "owner", editedAt: 5, extra: deviceToken }]), {
      kind: "scripts", accountId: "account",
      scripts: [row, { scriptId: "other", title: "x".repeat(300), level: "owner", editedAt: 5 }]
    }],
    [() => json([]), { kind: "scripts", accountId: "account", scripts: [] }],
    ...[{ scriptId: "a/b" }, { title: 1 }, { level: "admin" }, { editedAt: "now" }].map(bad =>
      [() => json([{ ...row, ...bad }]), refused]),
    [() => json({}), refused],
    [() => new globalThis.Response("Welcome"), refused],
    [() => new globalThis.Response(null, { status: 404 }), refused],
    [() => new globalThis.Response(null, { status: 403 }), revoked],
    [() => new globalThis.Response(null, { status: 503 }), { kind: "failed", reason: "unreachable" }]
  ];
  for (const [respond, expected] of cases) {
    const client = account.createRelayAccountClient({
      read: () => ({ ...metadata, token: deviceToken }), save() {}, erase() {}
    }, {
      parse: value => new URL(value), timeout: () => globalThis.AbortSignal.timeout(1000),
      async request(target, init) {
        if (init.method === "HEAD") return new globalThis.Response(null, { headers: { "Splitpage-Deployment": deployment } });
        assert.equal(target, address + "/api/accounts/account/scripts");
        assert.equal(init.method, "GET");
        assert.equal(init.referrerPolicy, "strict-origin");
        assert.equal(init.headers.Authorization, `Bearer ${deviceToken}`);
        return respond();
      }
    });
    assert.deepEqual(await client(address, deployment, ["list-scripts"]), expected);
  }
});
