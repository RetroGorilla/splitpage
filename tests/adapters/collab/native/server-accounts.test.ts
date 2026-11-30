import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { WebSocket } from "ws";
import { tokenHash } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { runOwnerCommand } from "../../../../collab-server/owner-command.ts";
import { DB_NAME } from "../../../../collab-server/storage.ts";
import { NAME, ORIGIN, serverHarness } from "./server-harness.ts";

interface Enrolled {
  accountId: string;
  deviceId: string;
  displayName: string;
  token: string;
}

async function fixture(t: TestContext, withOperator = true) {
  const kit = serverHarness(t);
  kit.seed();
  const secondary = kit.provision("viewer-script", kit.directory, "viewer");
  const managementSecret = withOperator ? randomBytes(32).toString("base64url") : "";
  const run = kit.launch({ SPLITPAGE_MANAGEMENT_SECRET: managementSecret });
  const port = await run.port();
  const operator = (path: string, method = "GET", data?: object) =>
    run.owner(path, { method, ...(data && { body: JSON.stringify(data) }) }, managementSecret);
  const device = (path: string, token: string | null, method = "GET", data?: object, origin = ORIGIN) =>
    run.owner(path, { method, headers: { Origin: origin }, ...(data && { body: JSON.stringify(data) }) }, token);
  const read = (readOnly = true) => new DatabaseSync(join(kit.directory, DB_NAME), { readOnly, timeout: 5000 });
  async function createAccount(displayName = "Riley") {
    const response = await operator("accounts", "POST", { displayName });
    assert.equal(response.status, 201);
    const { accountId } = await response.json() as { accountId: string };
    const path = `accounts/${accountId}`;
    const mint = await operator(`${path}/enrolments`, "POST");
    assert.equal(mint.status, 201);
    const { code } = await mint.json() as { code: string };
    kit.redact(code);
    return { accountId, path, code };
  }
  const enrol = (code: string, label = "Desk") => device("accounts/enrol", null, "POST", { code, label });
  async function enrolled(code: string, label?: string): Promise<Enrolled> {
    const response = await enrol(code, label);
    assert.equal(response.status, 201);
    const record = await response.json() as Enrolled;
    kit.redact(record.token);
    return record;
  }
  const exchangeRequest = (token: string, proof = kit.invitation().token, script = NAME) =>
    device(`scripts/${script}/account-credential`, token, "POST", { proof });
  async function exchange(token: string, proof?: string, script?: string) {
    const response = await exchangeRequest(token, proof, script);
    assert.equal(response.status, 201);
    const issued = await response.json() as { id: string; token: string; level: string };
    kit.redact(issued.token);
    return issued;
  }
  return { kit, run, port, read, operator, device, createAccount, enrol, enrolled, exchangeRequest, exchange, secondary, managementSecret };
}

async function socketAuth(t: TestContext, port: number, token: string, script = NAME, roles = false) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}?wire=1&schema=1${roles ? "&roles=1" : ""}`, { origin: ORIGIN });
  t.after(() => socket.terminate());
  await once(socket, "open", { signal: t.signal });
  const encoder = createEncoder();
  writeVarString(encoder, script);
  writeVarUint(encoder, MessageType.Auth);
  writeVarUint(encoder, 0);
  writeVarString(encoder, token);
  const received = once(socket, "message", { signal: t.signal });
  socket.send(toUint8Array(encoder));
  const [message] = await received;
  const decoder = createDecoder(message as Buffer);
  assert.equal(readVarString(decoder), script);
  assert.equal(readVarUint(decoder), MessageType.Auth);
  const result = readVarUint(decoder);
  const reason = readVarString(decoder);
  return { socket, result, reason };
}

test("a relay with no operator secret or accounts still syncs existing invitations", { timeout: 20_000 }, async t => {
  const { kit, port, operator, read } = await fixture(t, false);
  using db = read();
  assert.equal(db.prepare("SELECT count(*) AS total FROM accounts").get()?.total, 0);
  assert.equal((await operator("accounts")).status, 403);
  const copy = kit.copy(port);
  await kit.until(() => copy.relay.status().firstSyncDone || undefined);
  assert.equal(copy.text(), "word");
});

test("operator and same-account devices manage one-use enrolment and keep hashes private", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  assert.deepEqual(await (await f.operator("accounts")).json(), []);
  const { accountId, path, code } = await f.createAccount();
  const other = await f.createAccount("Other");
  const [listed] = (await (await f.operator("accounts")).json() as Record<string, unknown>[]).filter(row => row.accountId === accountId);
  assert.equal(listed?.status, "active");
  assert.equal(listed?.canHost, false);
  assert.equal(listed?.maxScripts, null);
  assert.equal((await f.device("accounts/enrol", null, "POST", { code, label: "Desk" }, "https://unlisted.test")).status, 403);
  assert.equal((await f.run.owner("accounts/enrol", { method: "POST", body: JSON.stringify({ code, label: "Desk" }) }, null)).status, 403);
  const concurrent = await Promise.all([f.enrol(code), f.enrol(code)]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 403]);
  const succeeded = concurrent.find(response => response.ok);
  assert.ok(succeeded);
  const first = await succeeded.json() as Enrolled;
  f.kit.redact(first.token);
  assert.equal(first.accountId, accountId);
  assert.equal(first.displayName, "Riley");
  assert.equal((await f.device(`${other.path}/devices`, first.token)).status, 403);
  assert.equal((await f.device("accounts", first.token)).status, 403);
  const add = await f.device(`${path}/enrolments`, first.token, "POST");
  assert.equal(add.status, 201);
  assert.equal(add.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(add.headers.get("cache-control"), "no-store");
  const { code: secondCode, expiresAt } = await add.json() as { code: string; expiresAt: number };
  assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 600_000);
  const second = await f.enrolled(secondCode, "Laptop");
  assert.equal(second.accountId, accountId);
  assert.notEqual(second.deviceId, first.deviceId);
  const devices = await (await f.device(`${path}/devices`, second.token)).text();
  assert.deepEqual((JSON.parse(devices) as { label: string }[]).map(row => row.label), ["Desk", "Laptop"]);
  for (const value of [code, secondCode, first.token, second.token, "token_hash", "code_hash"]) assert.ok(!devices.includes(value));
  using db = f.read(false);
  const savedDevice = db.prepare("SELECT token_hash FROM account_devices WHERE id = ?").get(first.deviceId)?.token_hash;
  assert.deepEqual(Buffer.from(savedDevice as Uint8Array), tokenHash(first.token));
  const savedEnrolment = db.prepare("SELECT used_at, created_by_device_id FROM account_enrolments WHERE code_hash = ?").get(tokenHash(secondCode));
  assert.equal(savedEnrolment?.created_by_device_id, first.deviceId);
  assert.equal(typeof savedEnrolment?.used_at, "number");
  db.prepare("UPDATE account_enrolments SET expires_at = ? WHERE code_hash = ?").run(Date.now() - 1, tokenHash(other.code));
  assert.equal((await f.enrol(other.code)).status, 403);
  const logs = f.run.errors() + f.run.output();
  for (const value of [code, secondCode, first.token, second.token]) assert.ok(!logs.includes(value));
});

test("script credentials require a same-script proof and preserve its grant through WebSocket admission", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const account = await f.createAccount();
  const { token, accountId, deviceId } = await f.enrolled(account.code);
  const denied = await socketAuth(t, f.port, token);
  assert.deepEqual([denied.result, denied.reason], [1, "permission-denied"]);
  assert.equal((await f.device(`scripts/${NAME}/versions`, token)).status, 403);
  assert.equal((await f.exchangeRequest(token, randomBytes(32).toString("base64url"))).status, 403);
  assert.equal((await f.exchangeRequest(token, f.secondary.token)).status, 403);
  const issued = await f.exchange(token);
  using db = f.read(false);
  const binding = db.prepare("SELECT account_id, account_device_id, script, access_level, account_grant FROM invitations WHERE id = ?").get(issued.id);
  assert.deepEqual({ ...binding }, {
    account_id: accountId, account_device_id: deviceId, script: NAME, access_level: "owner", account_grant: f.kit.invitation().id
  });
  assert.equal(issued.level, "owner");
  assert.equal((await socketAuth(t, f.port, issued.token, "viewer-script")).result, 1);
  const allowed = await socketAuth(t, f.port, issued.token);
  assert.deepEqual([allowed.result, allowed.reason], [2, "read-write"]);
  const closed = once(allowed.socket, "close", { signal: t.signal });
  const refreshed = await f.exchange(token);
  assert.notEqual(refreshed.id, issued.id);
  assert.equal((await closed)[0], 4403);
  assert.equal((await f.exchangeRequest(token, refreshed.token)).status, 403);

  const viewer = await f.exchange(token, f.secondary.token, "viewer-script");
  assert.equal(viewer.level, "viewer");
  assert.equal((await socketAuth(t, f.port, viewer.token, "viewer-script")).reason, "unsupported-version");
  const view = await socketAuth(t, f.port, viewer.token, "viewer-script", true);
  assert.deepEqual([view.result, view.reason], [2, "readonly"]);
  db.prepare("UPDATE account_devices SET revoked_at = 1 WHERE id = ?").run(deviceId);
  const stale = await socketAuth(t, f.port, refreshed.token);
  assert.deepEqual([stale.result, stale.reason], [1, "access-removed"]);
});

test("a device cannot rotate a sibling device's bearer", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const account = await f.createAccount();
  const first = await f.enrolled(account.code);
  const { code } = await (await f.device(`${account.path}/enrolments`, first.token, "POST")).json() as { code: string };
  const second = await f.enrolled(code, "Sibling");
  const path = `${account.path}/devices/${second.deviceId}/rotate`;
  const denied = await f.device(path, first.token, "POST");
  assert.equal(denied.status, 403);
  assert.equal(await denied.text(), "");
  assert.equal((await f.exchange(second.token)).level, "owner");
  assert.equal((await f.device(path, second.token, "POST")).status, 200);
  assert.equal((await f.exchangeRequest(second.token)).status, 403);
});

test("minting caps live enrolments and prunes spent, expired and revoked rows per account", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const account = await f.createAccount();
  const other = await f.createAccount("Other");
  const mint = () => f.operator(`${account.path}/enrolments`, "POST");
  const attempts = await Promise.all(Array.from({ length: 9 }, mint));
  assert.equal(attempts.filter(response => response.status === 201).length, 7);
  assert.equal(attempts.filter(response => response.status === 429).length, 2);
  const issued = await Promise.all(attempts.filter(response => response.ok).map(response => response.json() as Promise<{ code: string }>));
  const [expires, revoked] = issued;
  assert.ok(expires && revoked);
  await f.enrolled(account.code);
  using db = f.read(false);
  const total = db.prepare("SELECT count(*) AS total FROM account_enrolments WHERE account_id = ?");
  const exists = db.prepare("SELECT 1 FROM account_enrolments WHERE code_hash = ?");
  assert.equal(total.get(account.accountId)?.total, 8);
  db.prepare("UPDATE account_enrolments SET expires_at = 1 WHERE code_hash = ?").run(tokenHash(expires.code));
  db.prepare("UPDATE account_enrolments SET revoked_at = 1 WHERE code_hash = ?").run(tokenHash(revoked.code));
  assert.equal((await mint()).status, 201);
  assert.equal(total.get(account.accountId)?.total, 6);
  for (const code of [account.code, expires.code, revoked.code]) assert.equal(exists.get(tokenHash(code)), undefined);
  assert.ok(exists.get(tokenHash(other.code)));
});

test("a password change retires account grants derived from the link and password exchanges", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const account = await f.createAccount();
  const { token } = await f.enrolled(account.code);
  const reset = await f.operator(`scripts/${NAME}/reset`, "POST");
  assert.equal(reset.status, 200);
  const { token: link } = await reset.json() as { token: string };
  const changePassword = (password: string | null) => f.operator(`scripts/${NAME}/password`, "PUT", { password });
  const admitted = await f.exchange(token, link);
  assert.equal(admitted.level, "editor");
  const live = await socketAuth(t, f.port, admitted.token);
  const closed = once(live.socket, "close", { signal: t.signal });
  assert.equal((await changePassword("Shared password")).status, 204);
  assert.equal((await closed)[0], 4403);
  assert.equal((await f.exchangeRequest(token, link)).status, 403);
  const response = await f.device(`scripts/${NAME}/password-exchange`, link, "POST", { password: "Shared password" });
  assert.equal(response.status, 200);
  const { token: passwordProof } = await response.json() as { token: string };
  const viaPassword = await f.exchange(token, passwordProof);
  assert.equal(viaPassword.level, "editor");
  assert.equal((await changePassword(null)).status, 204);
  assert.equal((await socketAuth(t, f.port, viaPassword.token)).result, 1);
  assert.equal((await socketAuth(t, f.port, admitted.token)).result, 1);
  assert.equal((await f.exchange(token, link)).level, "editor");
});

for (const mutation of ["disable", "revoke", "rotate"] as const) {
  test(`${mutation} revokes every derived grant for the affected device and closes its live sockets`, { timeout: 20_000 }, async t => {
    const f = await fixture(t);
    const account = await f.createAccount();
    const first = await f.enrolled(account.code);
    const { code } = await (await f.device(`${account.path}/enrolments`, first.token, "POST")).json() as { code: string };
    const second = await f.enrolled(code, "Second");
    const { code: pending } = await (await f.device(`${account.path}/enrolments`, first.token, "POST")).json() as { code: string };
    const primary = await f.exchange(first.token);
    const secondary = await f.exchange(first.token, f.secondary.token, "viewer-script");
    const peer = await f.exchange(second.token);
    const live = await Promise.all([
      socketAuth(t, f.port, primary.token), socketAuth(t, f.port, secondary.token, "viewer-script", true),
      socketAuth(t, f.port, peer.token)
    ]);
    assert.deepEqual(live.map(socket => socket.result), [2, 2, 2]);
    const closed = Promise.all(live.slice(0, mutation === "disable" ? 3 : 2).map(({ socket }) =>
      once(socket, "close", { signal: t.signal })));
    const path = `${account.path}/devices/${first.deviceId}`;
    const response = mutation === "disable" ? await f.operator(account.path, "PATCH", { enabled: false }) :
      mutation === "rotate" ? await f.device(`${path}/rotate`, first.token, "POST") : await f.operator(path, "DELETE");
    assert.equal(response.status, mutation === "rotate" ? 200 : 204);
    const closures = await closed;
    for (const [code, reason] of closures) assert.deepEqual([code, String(reason)], [4403, "access-removed"]);
    using db = f.read();
    const revoked = db.prepare("SELECT revoked FROM invitations WHERE id = ?");
    assert.equal(revoked.get(primary.id)?.revoked, 1);
    assert.equal(revoked.get(secondary.id)?.revoked, 1);
    assert.equal(revoked.get(peer.id)?.revoked, mutation === "disable" ? 1 : 0);
    assert.equal((await f.exchangeRequest(first.token)).status, 403);
    assert.equal((await f.enrol(pending)).status, 403);
    assert.equal((await socketAuth(t, f.port, primary.token)).reason, "access-removed");
    if (mutation === "disable") {
      assert.equal((await f.operator(account.path, "PATCH", { enabled: true })).status, 204);
      assert.equal((await socketAuth(t, f.port, primary.token)).reason, "access-removed");
      assert.equal((await f.exchange(first.token)).level, "owner");
    } else if (mutation === "rotate") {
      const { token } = await response.json() as { token: string };
      assert.equal((await f.exchange(token)).level, "owner");
    }
    if (mutation !== "disable") assert.equal(live[2]?.socket.readyState, WebSocket.OPEN);
  });
}

test("backup verifies the account rows and isolated restore revokes credentials and enrolments", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const account = await f.createAccount();
  const device = await f.enrolled(account.code);
  const issued = await f.exchange(device.token);
  const { code: consumed } = await (await f.device(`${account.path}/enrolments`, device.token, "POST")).json() as { code: string };
  const { code } = await (await f.device(`${account.path}/enrolments`, device.token, "POST")).json() as { code: string };
  await f.enrolled(consumed, "Second");
  const bundle = await backupRelay({ SPLITPAGE_DATA_DIR: f.kit.directory });
  const archive = join(f.kit.directory, "backups", bundle);
  const restored = join(f.kit.directory, "isolated");
  using source = f.read();
  const copyPath = join(f.kit.directory, "verification.sqlite");
  await backup(source, copyPath);
  using copy = new DatabaseSync(copyPath);
  verifyCopy(source, copy);
  for (const [table, column] of [["accounts", "created_at"], ["account_devices", "last_seen_at"], ["account_enrolments", "expires_at"]]) {
    copy.exec("BEGIN");
    copy.exec(`UPDATE ${table} SET ${column} = 1`);
    assert.throws(() => verifyCopy(source, copy), new RegExp(`${table} differ`));
    copy.exec("ROLLBACK");
  }
  await restoreRelay(archive, restored);
  using isolated = new DatabaseSync(join(restored, DB_NAME));
  assert.equal(isolated.prepare("SELECT status FROM accounts WHERE id = ?").get(account.accountId)?.status, "active");
  for (const table of ["account_devices", "account_enrolments"]) {
    assert.equal(isolated.prepare(`SELECT count(*) AS total FROM ${table} WHERE revoked_at IS NULL`).get()?.total, 0);
    assert.equal(source.prepare(`SELECT count(*) AS total FROM ${table} WHERE revoked_at IS NULL`).get()?.total, 2);
  }
  assert.equal(isolated.prepare("SELECT revoked FROM invitations WHERE id = ?").get(issued.id)?.revoked, 1);
  assert.equal((await f.enrol(code, "Still valid on the live relay")).status, 201);
});

test("operator CLI creates, lists and changes accounts and revokes a device", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const cli = async <T = null>(...args: string[]): Promise<T> => {
    let result = "";
    await runOwnerCommand(["https://relay.test", ...args], { SPLITPAGE_MANAGEMENT_SECRET: f.managementSecret }, {
      fetch: (url, init) => fetch(new URL(new URL(String(url)).pathname, `http://127.0.0.1:${f.port}`), init),
      stdout: line => { result += line; }
    });
    return (result ? JSON.parse(result) : null) as T;
  };
  const { accountId } = await cli<{ accountId: string }>("account-create", "CLI account");
  const accounts = () => cli<[{ displayName: string; status: string }]>("accounts");
  const devices = () => cli<[{ deviceId: string; revokedAt: number | null }]>("account-devices", accountId);
  assert.equal((await accounts())[0].displayName, "CLI account");
  const { code, link } = await cli<{ code: string; link: string }>("account-enrolment", accountId);
  assert.equal(link, `https://relay.test/?enrol#${code}`);
  const device = await f.enrolled(code);
  assert.equal((await devices())[0].deviceId, device.deviceId);
  await cli("account-disable", accountId);
  assert.equal((await accounts())[0].status, "disabled");
  await cli("account-enable", accountId);
  assert.equal((await accounts())[0].status, "active");
  await cli("account-revoke-device", accountId, device.deviceId);
  assert.equal(typeof (await devices())[0].revokedAt, "number");
});
