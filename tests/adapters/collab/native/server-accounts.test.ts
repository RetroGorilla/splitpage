import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { get } from "node:http";
import type { IncomingMessage } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { SharingChange, SharingPeople } from "../../../../shared/collaboration-sharing.ts";
import { MessageType } from "@hocuspocus/provider";
import { createDecoder, readVarString, readVarUint } from "lib0/decoding";
import { createEncoder, toUint8Array, writeVarString, writeVarUint } from "lib0/encoding";
import { WebSocket } from "ws";
import { tokenHash } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { runOwnerCommand } from "../../../../collab-server/owner-command.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { appendText, contentHash, NAME, ORIGIN, removeAccountSchema, removeMembershipSchema, serverHarness } from "./server-harness.ts";

interface Enrolled {
  accountId: string;
  deviceId: string;
  displayName: string;
  token: string;
}

async function fixture(t: TestContext, withOperator = true) {
  const kit = serverHarness(t);
  const state = kit.seed();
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
  return { kit, state, run, port, read, operator, device, createAccount, enrol, enrolled, exchangeRequest, exchange, secondary, managementSecret };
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

test("approval grants nothing until an owner approves one device, with bounded and idempotent requests", { timeout: 20_000 }, async t => {
  const { kit, state, run, port, read, managementSecret } = await fixture(t);
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state, managementSecret, "secret");
  assert.ok(owner && guest);
  const path = `scripts/${scriptId}`;
  const edit = (change: SharingChange, token = owner.token) =>
    run.owner(path + "/sharing-people", { method: "PATCH", body: JSON.stringify(change) }, token);
  assert.equal((await edit(["policy", "approval"], guest.token)).status, 403);
  assert.equal((await edit(["policy", "approval"])).status, 200);
  const picture = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex");
  const picturePath = path + "/pictures/" + contentHash(picture);
  assert.equal((await run.owner(picturePath, { method: "PUT", headers: { "Content-Type": "image/png" }, body: picture }, owner.token)).status, 201);
  const linkRefused = await socketAuth(t, port, guest.token, scriptId, true);
  assert.equal(linkRefused.result, 1);
  assert.equal(linkRefused.reason, "awaiting-approval");
  const guestToken = guest.token;
  function applicant(displayName: string) {
    const token = randomBytes(32).toString("base64url");
    kit.redact(token);
    return { token, submit: (password: string | null = "secret") => run.owner(path + "/password-exchange", {
      method: "POST", body: JSON.stringify({ password, requestToken: token, displayName })
    }, guestToken) };
  }
  const first = applicant("First"), second = applicant("Second");
  assert.equal((await first.submit(null)).status, 428);
  assert.equal((await first.submit("wrong")).status, 401);
  for (const response of await Promise.all([first.submit(), second.submit(), first.submit()])) {
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { status: "awaiting-approval" });
  }
  const list = await (await run.owner(path + "/sharing-people", {}, owner.token)).json() as SharingPeople;
  assert.equal(list.policy, "approval");
  assert.deepEqual(list.requests.map(request => request.displayName).sort(), ["First", "Second"]);
  const firstId = list.requests.find(request => request.displayName === "First")?.id;
  const secondId = list.requests.find(request => request.displayName === "Second")?.id;
  assert.ok(firstId && secondId);
  for (const token of [guest.token, first.token, second.token]) {
    for (const resource of [path + "/history/v1", path + "/versions", picturePath]) {
      const response = await run.owner(resource, {}, token);
      assert.equal(response.status, 403);
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
  }
  assert.equal((await socketAuth(t, port, first.token, scriptId, true)).reason, "awaiting-approval");
  assert.equal((await run.owner(path + "/join-status", {}, first.token)).status, 202);
  const approvals = await Promise.all([edit(["request", firstId, "viewer"]), edit(["request", firstId, "viewer"])]);
  assert.deepEqual(approvals.map(response => response.status), [200, 200]);
  assert.equal((await edit(["request", secondId, null])).status, 200);
  assert.equal((await edit(["request", secondId, null])).status, 200);
  assert.equal((await edit(["request", secondId, "editor"])).status, 409);
  assert.equal((await edit(["request", firstId, null])).status, 409);
  assert.equal((await edit(["request", firstId, "editor"])).status, 409);
  assert.deepEqual(await (await first.submit()).json(), { status: "approved" });
  assert.deepEqual(await (await run.owner(path + "/join-status", {}, first.token)).json(), { status: "approved" });
  assert.deepEqual(await (await run.owner(path + "/join-status", {}, second.token)).json(), { status: "declined" });
  assert.equal((await socketAuth(t, port, first.token, scriptId, true)).reason, "readonly");
  assert.equal((await socketAuth(t, port, second.token, scriptId, true)).result, 1);
  assert.equal((await run.owner(picturePath, {}, first.token)).status, 200);
  assert.equal((await run.owner(picturePath, {}, second.token)).status, 403);
  using db = read();
  assert.equal(db.prepare("SELECT count(*) AS count FROM invitations WHERE script = ? AND kind = 'device'").get(scriptId)?.count, 1);
  for (let i = 0; i < 32; i++) assert.equal((await applicant("Queued").submit()).status, 202);
  assert.equal((await applicant("Overflow").submit()).status, 429);
  assert.equal(db.prepare("SELECT count(*) AS count FROM invitations WHERE script = ? AND kind = 'device'").get(scriptId)?.count, 1);
});

test("concurrent different approval decisions report one success and preserve the winning role", async t => {
  const { kit, state, run, read, managementSecret } = await fixture(t);
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state, managementSecret);
  assert.ok(owner && guest);
  const path = `scripts/${scriptId}`;
  const edit = (change: SharingChange) =>
    run.owner(path + "/sharing-people", { method: "PATCH", body: JSON.stringify(change) }, owner.token);
  assert.equal((await edit(["policy", "approval"])).status, 200);
  for (const competingRole of [null, "viewer"] as const) {
    const requestToken = randomBytes(32).toString("base64url");
    kit.redact(requestToken);
    assert.equal((await run.owner(path + "/password-exchange", {
      method: "POST", body: JSON.stringify({ password: null, requestToken, displayName: "Waiting" })
    }, guest.token)).status, 202);
    const list = await (await run.owner(path + "/sharing-people", {}, owner.token)).json() as SharingPeople;
    const id = list.requests[0]?.id;
    assert.ok(id);
    const decisions = ["editor", competingRole] as const;
    const responses = await Promise.all(decisions.map(role => edit(["request", id, role])));
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
    const succeeded = responses[0]?.ok ? 0 : 1;
    const winner = decisions[succeeded];
    using db = read(false);
    const stored = db.prepare("SELECT status, approved_access_level, approved_invitation_id FROM join_requests WHERE id = ?").get(id);
    assert.equal(stored?.status, winner === null ? "declined" : "approved");
    assert.equal(stored?.approved_access_level, winner);
    if (typeof stored?.approved_invitation_id === "string") {
      db.prepare("DELETE FROM invitations WHERE id = ?").run(stored.approved_invitation_id);
    }
    assert.equal((await edit(["request", id, winner])).status, 200);
    assert.equal((await edit(["request", id, decisions[1 - succeeded] ?? null])).status, 409);
  }
});

test("an operator can configure a new script before its creation token is used without risking delayed abandon", async t => {
  const { state, run, operator, createAccount, read, managementSecret } = await fixture(t);
  const { accountId } = await createAccount();
  const changes: SharingChange[] = [["policy", "approval"], ["member", accountId, "viewer"]];
  for (const change of changes) {
    const creation = randomUUID();
    const { scriptId } = await run.createScriptWithCredentials(creation, state, managementSecret);
    using db = read();
    const script = db.prepare("SELECT status, untouched FROM scripts WHERE name = ?");
    assert.equal(script.get(scriptId)?.untouched, 1);
    assert.equal((await operator(`scripts/${scriptId}/sharing-people`, "PATCH", change)).status, 200);
    assert.equal((await operator(`creations/${creation}`, "DELETE")).status, 409);
    assert.deepEqual({ ...script.get(scriptId) }, { status: "active", untouched: 0 });
  }
});

test("membership previews leave invitation and device rows unchanged", async t => {
  const { run, state, device, read, createAccount, enrolled, managementSecret } = await fixture(t);
  const account = await enrolled((await createAccount("Verified Viewer")).code);
  const scripts = await Promise.all([1, 2].map(() =>
    run.createScriptWithCredentials(randomUUID(), state, managementSecret)));
  for (const { scriptId, owner } of scripts) {
    assert.ok(owner);
    assert.equal((await run.owner(`scripts/${scriptId}/sharing-people`, {
      method: "PATCH", body: JSON.stringify(["member", account.accountId, "viewer"])
    }, owner.token)).status, 200);
  }
  using db = read();
  const rows = () => ({
    grants: db.prepare("SELECT * FROM invitations WHERE account_id = ? ORDER BY id").all(account.accountId),
    device: db.prepare("SELECT * FROM account_devices WHERE id = ?").get(account.deviceId)
  });
  const preview = (script: string) => device(`scripts/${script}/account-membership`, account.token, "POST");
  const script = scripts[0]?.scriptId;
  const other = scripts[1]?.scriptId;
  assert.ok(script && other);
  const before = rows();
  const first = await preview(script);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { level: "viewer" });
  assert.deepEqual(rows(), before);
  const joined = await device(`scripts/${script}/account-credential`, account.token, "POST", {});
  assert.equal(joined.status, 201);
  const saved = rows();
  assert.equal(saved.grants.length, 1);
  for (const id of [script, other]) {
    assert.equal((await preview(id)).status, 200);
    assert.deepEqual(rows(), saved);
  }
  const revoked = await device(`accounts/${account.accountId}/devices/${account.deviceId}`, account.token, "DELETE");
  assert.equal(revoked.status, 204);
  const denied = await preview(script);
  assert.equal(denied.status, 403);
  assert.equal(await denied.text(), "");
});

test("member exchange retries preserve saved Viewer access, including randomly issued credentials", async t => {
  const { kit, run, port, device, read, createAccount, enrolled } = await fixture(t);
  const owner = kit.invitation().token;
  const account = await enrolled((await createAccount("Verified Viewer")).code);
  const path = `scripts/${NAME}`;
  assert.equal((await run.owner(path + "/sharing-people", {
    method: "PATCH", body: JSON.stringify(["member", account.accountId, "viewer"])
  }, owner)).status, 200);
  async function exchange() {
    const response = await device(path + "/account-credential", account.token, "POST", {});
    assert.equal(response.status, 201);
    const grant = await response.json() as { id: string; token: string; level: string };
    kit.redact(grant.token);
    return grant;
  }
  const initial = await exchange();
  assert.equal(initial.level, "viewer");
  const oldToken = randomBytes(32).toString("base64url");
  kit.redact(oldToken);
  using db = read(false);
  db.prepare("UPDATE invitations SET token_hash = ? WHERE id = ?").run(tokenHash(oldToken), initial.id);

  const saved = await exchange();
  const live = await socketAuth(t, port, saved.token, NAME, true);
  assert.equal(live.reason, "readonly");
  const repeated = await Promise.all([exchange(), exchange()]);
  assert.deepEqual(repeated, [saved, saved]);
  for (const token of [oldToken, saved.token]) {
    const history = await run.owner(path + "/history/v1", {}, token);
    assert.equal(history.status, 200);
    assert.equal((await history.json() as { accountDisplayName: string }).accountDisplayName, "Verified Viewer");
  }
  assert.equal(live.socket.readyState, WebSocket.OPEN);
  assert.equal(db.prepare("SELECT count(*) AS count FROM invitations WHERE account_id = ? AND script = ? AND revoked = 0")
    .get(account.accountId, NAME)?.count, 2);
});

test("members exchange without a link grant, and downgrade and removal revoke live credentials and downloads", { timeout: 20_000 }, async t => {
  const { kit, state, run, port, device, read, createAccount, enrolled, managementSecret } = await fixture(t);
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state, managementSecret);
  assert.ok(owner && guest);
  const path = `scripts/${scriptId}`;
  const edit = (change: SharingChange) => run.owner(path + "/sharing-people", { method: "PATCH", body: JSON.stringify(change) }, owner.token);
  assert.equal((await edit(["policy", "members"])).status, 200);
  const account = await createAccount("Verified Riley");
  const member = await enrolled(account.code);
  const stranger = await enrolled((await createAccount("Other")).code);
  const exchange = (token: string, proof?: string) => device(path + "/account-credential", token, "POST", { proof });
  assert.equal((await socketAuth(t, port, guest.token, scriptId, true)).reason, "members-only");
  assert.equal((await exchange(stranger.token, guest.token)).status, 403);
  const nonMember = await exchange(member.token);
  assert.equal(nonMember.status, 403);
  assert.deepEqual(await nonMember.json(), { reason: "not-member" });
  assert.equal((await edit(["member", member.accountId, "editor"])).status, 200);
  const credentials = await exchange(member.token);
  assert.equal(credentials.status, 201);
  const editor = await credentials.json() as { token: string; level: string };
  assert.equal(editor.level, "editor");
  const copy = kit.copy(port, undefined, scriptId, editor.token);
  await kit.until(() => copy.relay.status().firstSyncDone || undefined);
  appendText(copy.session, " member edit", 4);
  await kit.until(() => run.messages.includes(`stored:${scriptId}`) || undefined);
  const history = await (await run.owner(path + "/history/v1", {}, editor.token)).json() as {
    accountDisplayName: string; cuts: { sequence: number; editors: string[] }[]
  };
  assert.equal(history.accountDisplayName, "Verified Riley");
  assert.ok(history.cuts.some(cut => cut.editors.includes("Verified Riley")));
  assert.equal(history.cuts.some(cut => cut.editors.includes("writer")), false);
  assert.equal((await run.owner(path + "/permissions", { method: "PUT", body: '{"editorsCanName":true}' }, owner.token)).status, 204);
  assert.equal((await run.owner(path + "/history/v1/1/name", { method: "PUT", body: '"Draft"' }, editor.token)).status, 204);
  const cuts = await (await run.owner(path + "/history/v1", {}, owner.token)).json() as {
    cuts: { name: string; namedBy?: string }[]
  };
  assert.equal(cuts.cuts.find(cut => cut.name === "Draft")?.namedBy, "Verified Riley");
  assert.equal((await run.owner(path + "/reset", { method: "POST" }, owner.token)).status, 200);
  const closedEditor = await socketAuth(t, port, editor.token, scriptId, true);
  assert.equal(closedEditor.reason, "read-write");
  const downgrade = once(closedEditor.socket, "close", { signal: t.signal });
  assert.equal((await edit(["member", member.accountId, "viewer"])).status, 200);
  assert.equal((await downgrade)[0], 4403);
  assert.equal((await exchange(stranger.token)).status, 403);
  const viewer = await (await exchange(member.token)).json() as { token: string; level: string };
  kit.redact(viewer.token);
  assert.equal(viewer.level, "viewer");
  const admitted = await socketAuth(t, port, viewer.token, scriptId, true);
  assert.equal(admitted.reason, "readonly");
  const payload = Buffer.alloc(15 * 1024 * 1024);
  Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex").copy(payload);
  const picturePath = path + "/pictures/" + contentHash(payload);
  assert.equal((await run.owner(picturePath, { method: "PUT", headers: { "Content-Type": "image/png" }, body: payload }, owner.token)).status, 201);
  const streaming = await new Promise<IncomingMessage>((resolve, reject) => {
    get(`http://127.0.0.1:${port}/api/${picturePath}`, { headers: { Authorization: "Bearer " + viewer.token } }, resolve)
      .once("error", reject);
  });
  t.after(() => streaming.destroy());
  assert.equal(streaming.statusCode, 200);
  if (!streaming.readableLength) await once(streaming, "readable", { signal: t.signal });
  assert.ok(streaming.read(1024));
  const socketClosed = once(admitted.socket, "close", { signal: t.signal });
  assert.equal((await edit(["member", member.accountId, null])).status, 200);
  assert.equal((await socketClosed)[0], 4403);
  let delivered = 1024;
  await assert.rejects(async () => {
    for await (const chunk of streaming) delivered += (chunk as Buffer).byteLength;
  });
  assert.ok(delivered < payload.byteLength);
  assert.equal((await exchange(member.token)).status, 403);
  assert.equal((await run.owner(picturePath, {}, viewer.token)).status, 403);
  using db = read();
  assert.equal(db.prepare("SELECT count(*) AS count FROM invitations WHERE script = ? AND account_id = ? AND revoked = 0")
    .get(scriptId, member.accountId)?.count, 0);
});

test("backup preserves membership but isolated restore expires pending and approved requests and purge removes access records", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const { scriptId, owner, guest } = await f.run.createScriptWithCredentials(randomUUID(), f.state, f.managementSecret);
  assert.ok(owner && guest);
  const path = `scripts/${scriptId}`;
  const account = await f.createAccount();
  for (const change of [["member", account.accountId, "editor"], ["policy", "approval"]]) {
    assert.equal((await f.run.owner(path + "/sharing-people", { method: "PATCH", body: JSON.stringify(change) }, owner.token)).status, 200);
  }
  const requestToken = randomBytes(32).toString("base64url");
  f.kit.redact(requestToken);
  assert.equal((await f.run.owner(path + "/password-exchange", {
    method: "POST", body: JSON.stringify({ password: null, requestToken, displayName: "Waiting" })
  }, guest.token)).status, 202);
  const approvedToken = randomBytes(32).toString("base64url");
  f.kit.redact(approvedToken);
  assert.equal((await f.run.owner(path + "/password-exchange", {
    method: "POST", body: JSON.stringify({ password: null, requestToken: approvedToken, displayName: "Approved" })
  }, guest.token)).status, 202);
  const people = await (await f.run.owner(path + "/sharing-people", {}, owner.token)).json() as SharingPeople;
  const approved = people.requests.find(request => request.displayName === "Approved");
  assert.ok(approved);
  assert.equal((await f.run.owner(path + "/sharing-people", {
    method: "PATCH", body: JSON.stringify(["request", approved.id, "editor"])
  }, owner.token)).status, 200);
  const archive = join(f.kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: f.kit.directory }));
  const isolated = join(f.kit.directory, "isolated");
  await restoreRelay(archive, isolated);
  using restored = new DatabaseSync(join(isolated, DB_NAME));
  assert.equal(verifyDatabase(restored), 16);
  assert.equal(restored.prepare("SELECT access_level FROM script_members WHERE script_id = ?").get(scriptId)?.access_level, "editor");
  assert.deepEqual(restored.prepare("SELECT status FROM join_requests WHERE script_id = ?").all(scriptId).map(row => row.status),
    ["expired", "expired"]);
  assert.equal((await f.run.owner(path, { method: "DELETE" }, owner.token)).status, 204);
  assert.equal((await f.operator("purge", "POST", { script: scriptId, dryRun: false })).status, 200);
  using live = f.read();
  for (const table of ["script_members", "join_requests"]) {
    assert.equal(live.prepare(`SELECT count(*) AS count FROM ${table} WHERE script_id = ?`).get(scriptId)?.count, 0);
  }
});

for (const version of [8, 9, 10, 11, 12, 13, 14]) {
  test(`v${version} upgrades to v16 with link access and no required accounts`, t => {
    const kit = serverHarness(t);
    kit.seed();
    kit.provision(NAME);
    {
      using old = new DatabaseSync(join(kit.directory, DB_NAME));
      if (version === 14) removeMembershipSchema(old);
      else removeAccountSchema(old);
      if (version < 13) old.exec("ALTER TABLE scripts DROP COLUMN deleted_at");
      if (version < 12) old.exec("DROP TABLE update_journal; DROP TABLE update_quarantine");
      if (version < 11) old.exec("ALTER TABLE invitations DROP COLUMN access_level");
      if (version < 10) old.exec("ALTER TABLE scripts DROP COLUMN editors_can_name");
      if (version < 9) old.exec("DROP TABLE history_markers; DROP TABLE history_snapshots");
      old.exec(`PRAGMA user_version=${version}`);
      assert.equal(verifyDatabase(old), version);
    }
    using current = openWriter(kit.directory, version);
    assert.equal(verifyDatabase(current), 16);
    assert.equal(current.prepare("SELECT join_policy FROM scripts WHERE name = ?").get(NAME)?.join_policy, "link");
    for (const table of ["accounts", "script_members", "join_requests"]) {
      assert.equal(current.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count, 0);
    }
  });
}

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
  await assert.rejects(cli("account-host", accountId), /Usage/);
  await assert.rejects(cli("account-host", accountId, "1.25"), /Usage/);
  await cli("account-host", accountId, "0");
  const withHosting = await cli<[{ key: string; canHost: boolean; maxScripts: number }]>("accounts");
  assert.match(withHosting[0].key, /^[0-9a-f]{16}$/);
  assert.equal(withHosting[0].canHost, true);
  assert.equal(withHosting[0].maxScripts, 0);
  await cli("account-unhost", accountId);
  const withoutHosting = await cli<[{ canHost: boolean; maxScripts: null }]>("accounts");
  assert.equal(withoutHosting[0].canHost, false);
  assert.equal(withoutHosting[0].maxScripts, null);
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
