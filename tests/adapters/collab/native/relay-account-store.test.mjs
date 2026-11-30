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

test("desktop refuses the plaintext keystore before consuming a code", async t => {
  const { withoutKeyStore } = desktopStore(t);
  const { request, calls } = relay();
  const run = withoutKeyStore(request);
  assert.deepEqual(await run(address, deployment, ["enrol", enrolment, "Desk"]), { kind: "failed", reason: "storage" });
  assert.deepEqual(calls, []);
});
