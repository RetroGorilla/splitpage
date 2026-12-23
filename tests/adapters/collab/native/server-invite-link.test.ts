import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { TestContext } from "node:test";
import { scriptAccess, tokenHash } from "../../../../collab-server/access.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { purgeDeletedScripts } from "../../../../collab-server/purge.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { createBrowserOwnerSharing } from "../../../../src/adapters/collab/native/browser-owner-sharing.ts";
import { readInviteLinkToken } from "../../../../src/adapters/collab/native/invite-link-http.ts";
import { NOT_SCRIPT_TOKENS, SHORT_TOKEN } from "./script-token-fixture.ts";
import { contentHash, ORIGIN, removeLinkTokenSchema, serverHarness, socketAuth } from "./server-harness.ts";

const DEPLOYMENT = "link-relay";
type Issued = { id: string; token: string };

async function fixture(t: TestContext) {
  const kit = serverHarness(t);
  const state = kit.seed();
  const run = kit.launch({ SPLITPAGE_DEPLOYMENT_ID: DEPLOYMENT });
  await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const path = `scripts/${scriptId}`;
  const call = (suffix: string, method: string, token: string | null, data?: unknown) => run.owner(path + suffix, {
    method, headers: { Origin: ORIGIN }, ...(data !== undefined && { body: JSON.stringify(data) })
  }, token);
  async function link(token: string | null): Promise<[number, string | null]> {
    const response = await call("/link", "GET", token);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.text();
    if (response.status !== 200) {
      assert.equal(body, "");
      return [response.status, null];
    }
    const data = JSON.parse(body) as { token: string };
    assert.deepEqual(Object.keys(data), ["token"]);
    return [200, data.token];
  }
  const register = async (token: string | null, value: unknown) => (await call("/link", "PUT", token, value)).status;
  async function issue(role: "owner" | "guest" | "viewer"): Promise<Issued> {
    const response = await run.owner(path + "/invitations", { method: "POST", body: JSON.stringify({ role, label: role }) });
    assert.equal(response.status, 201);
    const issued = await response.json() as Issued;
    kit.redact(issued.token);
    return issued;
  }
  async function reset(): Promise<string> {
    const response = await call("/reset", "POST", owner?.token ?? null);
    assert.equal(response.status, 200);
    const { token } = await response.json() as Issued;
    kit.redact(token);
    return token;
  }
  function stored(): string[] {
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true, timeout: 5000 });
    return db.prepare("SELECT link_token FROM invitations WHERE script = ? AND link_token IS NOT NULL").all(scriptId)
      .map(row => String(row.link_token));
  }
  function forget(): void {
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
    db.prepare("UPDATE invitations SET link_token = NULL WHERE script = ?").run(scriptId);
  }
  function replaceToken(id: string, token: string): void {
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
    assert.equal(db.prepare("UPDATE invitations SET token_hash = ? WHERE id = ?").run(tokenHash(token), id).changes, 1);
  }
  return { kit, run, state, scriptId, owner, guest, call, link, register, issue, reset, stored, forget, replaceToken };
}

async function enrolAccount(f: Awaited<ReturnType<typeof fixture>>, displayName: string) {
  const created = await f.run.owner("accounts", { method: "POST", body: JSON.stringify({ displayName }) });
  const { accountId } = await created.json() as { accountId: string };
  const minted = await f.run.owner(`accounts/${accountId}/enrolments`, { method: "POST" });
  const { code } = await minted.json() as { code: string };
  const enrolled = await f.run.owner("accounts/enrol", { method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ code }) }, null);
  const { token } = await enrolled.json() as { token: string };
  f.kit.redact(code, token);
  return { accountId, token };
}

async function accountEditor(f: Awaited<ReturnType<typeof fixture>>, level: "editor" | "viewer"): Promise<string> {
  const { accountId, token } = await enrolAccount(f, level);
  assert.equal((await f.call("/sharing-people", "PATCH", f.owner.token, ["member", accountId, level])).status, 200);
  const exchanged = await f.call("/account-credential", "POST", token, {});
  assert.equal(exchanged.status, 201);
  const credential = await exchanged.json() as { token: string };
  f.kit.redact(credential.token);
  return credential.token;
}

test("owners and every kind of editor read the invite link, and viewers, strangers and the operator do not", async t => {
  const f = await fixture(t);
  const viewer = await f.issue("viewer");
  const editor = await f.issue("guest");
  const account = await accountEditor(f, "editor");
  const accountViewer = await accountEditor(f, "viewer");
  for (const token of [f.owner.token, f.guest.token, editor.token, account]) {
    assert.deepEqual(await f.link(token), [200, f.guest.token]);
  }
  for (const token of [viewer.token, accountViewer, randomBytes(32).toString("base64url"), null]) {
    assert.deepEqual(await f.link(token), [403, null]);
  }
  const operator = await f.run.owner(`scripts/${f.scriptId}/link`);
  assert.equal(operator.status, 403);

  for (const response of [await f.run.owner(`scripts/${f.scriptId}/invitations`), await f.run.owner("scripts"), await f.run.owner("status"),
    await f.call("/sharing-people", "GET", f.owner.token), await f.call("/password", "GET", f.owner.token)]) {
    assert.equal(response.status, 200);
    const body = await response.text();
    assert.equal(body.includes(f.guest.token) || body.includes("link_token"), false, "only the link read returns the token");
  }
  assert.equal((await f.run.owner(`invitations/${editor.id}`, { method: "DELETE" })).status, 204);
  assert.deepEqual(await f.link(editor.token), [403, null]);
  for (const output of [f.run.output(), f.run.errors()]) assert.equal(output.includes(f.guest.token), false);
});

test("resetting the link gives editors the new one, and revoking it or stopping sharing leaves none stored", async t => {
  const f = await fixture(t);
  const account = await accountEditor(f, "editor");
  const next = await f.reset();
  assert.notEqual(next, f.guest.token);
  assert.deepEqual(await f.link(account), [200, next]);
  assert.deepEqual(await f.link(next), [200, next]);
  assert.deepEqual(await f.link(f.guest.token), [403, null]);
  assert.deepEqual(f.stored(), [next]);

  const invitations = await (await f.run.owner(`scripts/${f.scriptId}/invitations`)).json() as { id: string; label: string; state: string }[];
  const current = invitations.find(entry => entry.label === "Guest" && entry.state === "active");
  assert.ok(current);
  assert.equal((await f.run.owner(`invitations/${current.id}`, { method: "DELETE" })).status, 204);
  assert.deepEqual(f.stored(), []);
  assert.deepEqual(await f.link(account), [404, null]);
  assert.equal(await f.register(f.owner.token, { token: next }), 409, "a revoked link cannot be registered again");

  const last = await f.reset();
  assert.deepEqual(await f.link(account), [200, last]);
  assert.equal((await f.call("", "DELETE", f.owner.token)).status, 204);
  assert.deepEqual(f.stored(), []);
  for (const token of [f.owner.token, account, last]) assert.deepEqual(await f.link(token), [403, null]);
  assert.equal(await f.register(f.owner.token, { token: last }), 409);
});

test("an owner registers only the script's active link, whatever its password or join policy", async t => {
  const f = await fixture(t);
  const editor = await f.issue("guest");
  const other = await f.run.createScriptWithCredentials(randomUUID(), f.state);
  assert.ok(other.owner && other.guest);
  f.forget();
  assert.deepEqual(await f.link(editor.token), [404, null]);
  for (const [value, status] of [
    [{ token: randomBytes(32).toString("base64url") }, 409], [{ token: f.owner.token }, 409], [{ token: editor.token }, 409],
    [{ token: other.guest.token }, 409], [{ token: "short" }, 400], [{}, 400], [{ token: f.guest.token, extra: 1 }, 400]
  ] as const) {
    assert.equal(await f.register(f.owner.token, value), status);
  }
  assert.equal(await f.register(editor.token, { token: f.guest.token }), 403);
  assert.equal(await f.register(other.owner.token, { token: f.guest.token }), 401);
  assert.equal(await f.register(null, { token: f.guest.token }), 401);
  assert.deepEqual(f.stored(), []);

  for (const [name, change, head] of [
    ["open", null, 204], ["password", ["/password", "PUT", { password: "Link password" }], 428],
    ["approval", ["/sharing-people", "PATCH", ["policy", "approval"]], 428],
    ["approval without a password", ["/password", "PUT", { password: null }], 202]
  ] as const) {
    if (change) assert.ok((await f.call(change[0], change[1], f.owner.token, change[2])).ok, name);
    f.forget();
    assert.equal((await f.call("/link", "HEAD", f.guest.token)).status, head, name);
    assert.equal(await f.register(f.owner.token, { token: f.guest.token }), 204, name);
    assert.deepEqual(await f.link(editor.token), [200, f.guest.token], name);
  }
});

test("a 22-character link token works at every relay entry point, and the relay still creates 43-character tokens", async t => {
  const f = await fixture(t);
  const port = await f.run.port();
  const editor = await f.issue("guest");
  f.forget();
  f.replaceToken(f.guest.id, SHORT_TOKEN);
  assert.equal(await f.register(f.owner.token, { token: SHORT_TOKEN }), 204);
  assert.deepEqual(f.stored(), [SHORT_TOKEN]);
  for (const token of [f.owner.token, editor.token, SHORT_TOKEN]) assert.deepEqual(await f.link(token), [200, SHORT_TOKEN]);
  for (const token of NOT_SCRIPT_TOKENS) assert.equal(await f.register(f.owner.token, { token }), 400, JSON.stringify(token));
  assert.equal(await f.register(f.owner.token, { token: SHORT_TOKEN.slice(1) + "x" }), 409, "a valid length is still only a guess");

  assert.equal((await f.call("/link", "HEAD", SHORT_TOKEN)).status, 204);
  assert.equal((await socketAuth(t, port, SHORT_TOKEN, f.scriptId)).result, 2);
  const open = await f.call("/password-exchange", "POST", SHORT_TOKEN, { password: null });
  assert.deepEqual([open.status, await open.json()], [200, { token: SHORT_TOKEN }]);

  const account = await enrolAccount(f, "guest account");
  const exchange = (proof: string) => f.call("/account-credential", "POST", account.token, { proof });
  const exchanged = await exchange(SHORT_TOKEN);
  assert.equal(exchanged.status, 201);
  const credential = await exchanged.json() as Issued;
  f.kit.redact(credential.token);
  assert.equal(credential.token.length, 43);
  for (const token of NOT_SCRIPT_TOKENS) assert.equal((await exchange(token)).status, 400, JSON.stringify(token));

  assert.equal((await f.call("/password", "PUT", f.owner.token, { password: "Link password" })).status, 204);
  const guarded = await f.call("/password-exchange", "POST", SHORT_TOKEN, { password: "Link password" });
  assert.equal(guarded.status, 200);
  const device = await guarded.json() as { token: string };
  f.kit.redact(device.token);
  assert.equal(device.token.length, 43);

  assert.deepEqual([f.guest.token.length, f.owner.token.length, editor.token.length, (await f.reset()).length], [43, 43, 43, 43]);
  assert.deepEqual(await f.link(SHORT_TOKEN), [403, null]);
});

test("a browser owner's link check registers an existing link so an editor can read it", async t => {
  const f = await fixture(t);
  const editor = await f.issue("guest");
  const origin = `http://127.0.0.1:${await f.run.port()}`;
  const requests: Promise<Response>[] = [];
  const manage = createBrowserOwnerSharing((...args) => {
    const request = fetch(...args);
    requests.push(request);
    return request;
  });
  const membership = { role: "owner", token: f.owner.token, guestLinkToken: f.guest.token } as const;
  f.forget();
  assert.equal(await readInviteLinkToken(origin, f.scriptId, editor.token, t.signal), null);
  for (const [password, required] of [[null, false], ["Link password", true]] as const) {
    assert.equal((await f.call("/password", "PUT", f.owner.token, { password })).status, 204);
    f.forget();
    requests.length = 0;
    assert.equal((await manage("check-link", `${DEPLOYMENT}/${f.scriptId}`, origin, membership)).linkPasswordRequired === true, required);
    assert.deepEqual((await Promise.all(requests)).map(response => response.status), [required ? 428 : 204, 204]);
    assert.equal(await readInviteLinkToken(origin, f.scriptId, editor.token, t.signal), f.guest.token);
  }
  await assert.rejects(readInviteLinkToken(origin, f.scriptId, (await f.issue("viewer")).token, t.signal), /refused/);
});

test("a v17 relay backs up, upgrades in place and keeps its links working until an owner registers one", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  let created: Awaited<ReturnType<ReturnType<typeof scriptAccess>["create"]>>;
  const rows = "SELECT id, script, label, token_hash, revoked, role, creation_id, kind, access_level FROM invitations ORDER BY id";
  const read = (db: DatabaseSync) => db.prepare(rows).all();
  let before: ReturnType<typeof read>;
  {
    using old = openWriter(kit.directory);
    created = await scriptAccess(old).create("v17-creation", state, Buffer.from(contentHash(state), "hex"));
    kit.redact(created.owner?.token, created.guest?.token);
    removeLinkTokenSchema(old);
    old.exec("PRAGMA user_version=17");
    assert.equal(verifyDatabase(old), 17);
    before = read(old);
  }
  const { scriptId, owner, guest } = created;
  assert.ok(owner && guest);
  assert.throws(() => openWriter(kit.directory).close(), /v17 must be backed up/);
  const run = kit.launch({}, new URL("./server-process.ts", import.meta.url));
  const port = await run.port();
  const schema = (db: DatabaseSync) => db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").all();
  {
    using upgraded = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
    using fresh = openWriter(join(kit.directory, "fresh"));
    assert.equal(verifyDatabase(upgraded), 18);
    assert.deepEqual(schema(upgraded), schema(fresh));
    assert.deepEqual(read(upgraded), before);
    assert.equal(upgraded.prepare("SELECT count(*) AS total FROM invitations WHERE link_token IS NOT NULL").get()?.total, 0);
  }
  const peer = kit.copy(port, undefined, scriptId, guest.token);
  await kit.until(() => peer.relay.status().firstSyncDone && peer.text() === "word" || undefined);
  const path = `scripts/${scriptId}/link`;
  assert.equal((await run.owner(path, {}, guest.token)).status, 404);
  assert.equal((await run.owner(path, { method: "PUT", body: JSON.stringify({ token: guest.token }) }, owner.token)).status, 204);
  assert.deepEqual(await (await run.owner(path, {}, guest.token)).json(), { token: guest.token });

  const [bundle] = readdirSync(join(kit.directory, "backups"));
  assert.ok(bundle);
  const isolated = join(kit.directory, "isolated-v17");
  await restoreRelay(join(kit.directory, "backups", bundle), isolated);
  {
    using restored = new DatabaseSync(join(isolated, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(restored), 17);
    assert.equal(restored.prepare("SELECT count(*) AS total FROM invitations WHERE revoked = 0").get()?.total, 0);
  }
  using reopened = openWriter(isolated, 17);
  assert.equal(verifyDatabase(reopened), 18);
});

test("a backup keeps the readable link, an isolated restore drops it, and storage refuses a token on a dead link", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  using db = openWriter(kit.directory);
  const access = scriptAccess(db);
  const hash = Buffer.from(contentHash(state), "hex");
  const { scriptId, owner, guest } = await access.create("backup-link", state, hash);
  assert.ok(owner && guest);
  kit.redact(owner.token, guest.token);
  const replay = await access.create("backup-link", state, hash);
  assert.ok(replay.guest);
  kit.redact(replay.owner?.token, replay.guest.token);
  const tokens = (source: DatabaseSync) => source.prepare("SELECT link_token FROM invitations WHERE link_token IS NOT NULL").all()
    .map(row => row.link_token);
  assert.deepEqual(tokens(db), [replay.guest.token], "a creation retry keeps only its new link");
  const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
  {
    using copy = new DatabaseSync(join(archive, DB_NAME));
    verifyCopy(db, copy);
    copy.exec("BEGIN; UPDATE invitations SET link_token = NULL");
    assert.throws(() => verifyCopy(db, copy), /invitations differ/);
    copy.exec("ROLLBACK");
    assert.throws(() => copy.prepare("UPDATE invitations SET revoked = 1 WHERE id = ?").run(replay.guest?.id ?? ""), /CHECK constraint/);
    assert.throws(() => copy.prepare("UPDATE invitations SET link_token = 'x' WHERE id = ?").run(replay.owner?.id ?? ""), /CHECK constraint/);
  }
  const isolated = join(kit.directory, "isolated");
  await restoreRelay(archive, isolated);
  {
    using restored = openWriter(isolated);
    assert.equal(verifyDatabase(restored), 18);
    assert.deepEqual(tokens(restored), []);
    const issued = scriptAccess(restored).resetGuests(scriptId);
    assert.ok(issued);
    kit.redact(issued.token);
    assert.deepEqual(tokens(restored), [issued.token]);
  }
  assert.equal(access.deleteScript(scriptId), true);
  assert.deepEqual(tokens(db), []);
  mkdirSync(join(kit.directory, "pictures"), { recursive: true });
  purgeDeletedScripts(db, kit.directory)({ script: scriptId }, false);

  const abandoned = await access.create("abandoned-link", state, hash);
  kit.redact(abandoned.owner?.token, abandoned.guest?.token);
  assert.equal(access.abandon("abandoned-link"), "deleted");
  assert.deepEqual(tokens(db), []);
});
