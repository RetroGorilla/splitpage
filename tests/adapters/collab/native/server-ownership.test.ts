import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import * as Y from "yjs";
import { scriptAccess } from "../../../../collab-server/access.ts";
import { relayAccounts } from "../../../../collab-server/accounts.ts";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { purgeDeletedScripts } from "../../../../collab-server/purge.ts";
import { DB_NAME, openWriter, verifyDatabase } from "../../../../collab-server/storage.ts";
import { ownershipTransfers, TRANSFER_OFFER_MS } from "../../../../collab-server/transfer.ts";
import type { ScriptPermissions, TransferOffer } from "../../../../shared/collaboration-ownership.ts";
import type { SharingPeople } from "../../../../shared/collaboration-sharing.ts";
import { buildNativeRestoreUpdate } from "../../../../src/adapters/collab/native/restore.ts";
import { seed, written } from "./restore-harness.ts";
import { contentHash, NAME, ORIGIN, removeTransferSchema, serverHarness, socketAuth } from "./server-harness.ts";

type Account = { accountId: string; deviceId: string; displayName: string; token: string; path: string };
type Credential = { id: string; token: string; level: string };
type RestoreMarker = { targetSequence: number; restoredBy: string; restoredByYou?: boolean };

const statusField = { kind: "beat", id: "A", field: "status" } as const;

async function relayFixture(t: TestContext, initial?: Uint8Array) {
  const kit = serverHarness(t, 60_000);
  const state = initial ?? kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const operator = (path: string, method = "GET", data?: object) =>
    run.owner(path, { method, ...(data && { body: JSON.stringify(data) }) });
  const call = (path: string, token: string | null, method = "GET", data?: unknown) =>
    run.owner(path, { method, headers: { Origin: ORIGIN }, ...(data !== undefined && { body: JSON.stringify(data) }) }, token);
  async function device(path: string, by?: Account): Promise<Omit<Account, "path">> {
    const minted = by ? await call(`${path}/enrolments`, by.token, "POST") : await operator(`${path}/enrolments`, "POST");
    assert.equal(minted.status, 201);
    const { code } = await minted.json() as { code: string };
    kit.redact(code);
    const enrolled = await call("accounts/enrol", null, "POST", { code, label: "Desk" });
    assert.equal(enrolled.status, 201);
    const record = await enrolled.json() as Omit<Account, "path">;
    kit.redact(record.token);
    return record;
  }
  async function account(displayName: string, maxScripts: number | null): Promise<Account> {
    const created = await operator("accounts", "POST", { displayName });
    assert.equal(created.status, 201);
    const path = `accounts/${(await created.json() as { accountId: string }).accountId}`;
    if (maxScripts !== null) assert.equal((await operator(`${path}/hosting`, "PATCH", { canHost: true, maxScripts })).status, 204);
    return { ...await device(path), path };
  }
  const create = (owner: Account, key = randomUUID()) => run.owner("scripts", {
    method: "POST", headers: { "Idempotency-Key": key, "Splitpage-Content-SHA256": contentHash(state) }, body: Buffer.from(state)
  }, owner.token);
  async function hosted(owner: Account, key = randomUUID()) {
    const response = await create(owner, key);
    assert.equal(response.status, 200);
    const created = await response.json() as { scriptId: string; owner: Credential; guest: Credential };
    kit.redact(created.owner.token, created.guest.token);
    return created;
  }
  const offer = (script: string, token: string | null, accountId: string) =>
    call(`scripts/${script}/transfer-offer`, token, "PUT", { accountId });
  async function offered(script: string, token: string, recipient: Account): Promise<TransferOffer> {
    const response = await offer(script, token, recipient.accountId);
    assert.equal(response.status, 201);
    return (await response.json() as { offer: TransferOffer }).offer;
  }
  async function outgoing(script: string, token: string): Promise<TransferOffer | null> {
    const response = await call(`scripts/${script}/transfer-offer`, token);
    assert.equal(response.status, 200);
    return (await response.json() as { offer: TransferOffer | null }).offer;
  }
  async function received(who: Account): Promise<TransferOffer[]> {
    const response = await call(`${who.path}/transfer-offers`, who.token);
    assert.equal(response.status, 200);
    return await response.json() as TransferOffer[];
  }
  const decide = (who: Pick<Account, "token" | "path">, id: string, decision: "accept" | "decline", path = who.path) =>
    call(`${path}/transfer-offers/${id}/${decision}`, who.token, "POST");
  async function accepted(response: Response): Promise<Credential & { scriptId: string }> {
    assert.equal(response.status, 201);
    const issued = await response.json() as Credential & { scriptId: string };
    kit.redact(issued.token);
    assert.equal(issued.level, "owner");
    return issued;
  }
  async function refused(response: Response, status: number, reason?: string) {
    assert.equal(response.status, status);
    assert.deepEqual(reason === undefined ? await response.text() : await response.json(), reason === undefined ? "" : { reason });
  }
  async function exchange(who: Pick<Account, "token">, script: string): Promise<Credential> {
    const response = await call(`scripts/${script}/account-credential`, who.token, "POST", {});
    assert.equal(response.status, 201);
    const issued = await response.json() as Credential;
    kit.redact(issued.token);
    return issued;
  }
  function inspect<T>(read: (db: DatabaseSync) => T): T {
    using db = new DatabaseSync(join(kit.directory, DB_NAME), { timeout: 5000 });
    return read(db);
  }
  const ownerOf = (script: string) => inspect(db => db.prepare("SELECT owner_account_id FROM scripts WHERE name = ?").get(script)?.owner_account_id);
  const head = (script: string, token: string) => run.owner(`scripts/${script}/link`, { method: "HEAD" }, token);
  return { kit, run, port, operator, call, device, account, create, hosted, offer, offered, outgoing, received, decide, accepted, refused, exchange, inspect, ownerOf, head };
}

type Fixture = Awaited<ReturnType<typeof relayFixture>>;

async function restoreKit(f: Fixture, scriptId: string, writerToken: string, ownerToken: string) {
  const writer = f.kit.copy(f.port, { kind: "empty" }, scriptId, writerToken);
  await f.kit.until(() => writer.text() === "alpha" || undefined);
  written(writer.session.commands.setField(statusField, "shot"));
  await f.kit.until(() => f.run.messages.includes(`stored:${scriptId}`) || undefined);
  const cut = await f.run.owner(`scripts/${scriptId}/history/v1/1`, {}, ownerToken);
  assert.equal(cut.status, 200);
  const original = new Uint8Array(await cut.arrayBuffer());
  function proposal() {
    const old = Y.createDocFromSnapshot(writer.session.ydoc, Y.decodeSnapshotV2(original));
    try {
      const update = buildNativeRestoreUpdate(writer.session.ydoc, old);
      assert.ok(update);
      return { snapshot: Y.snapshot(writer.session.ydoc), update };
    } finally { old.destroy(); }
  }
  function restore(token: string, restoredBy?: string) {
    const { snapshot, update } = proposal();
    const encoded = Y.encodeSnapshotV2(snapshot);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(encoded.length);
    return f.run.owner(`scripts/${scriptId}/history/v1/1/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", ...(restoredBy !== undefined && { "Splitpage-Restored-By": restoredBy }) },
      body: Buffer.concat([length, encoded, update])
    }, token);
  }
  async function held(token: string, restoredBy: string, meanwhile: () => Promise<void>) {
    const count = (message: string) => f.run.messages.filter(entry => entry === message).length;
    const armed = count("commit-armed"), heldWrites = count("commit-held");
    f.run.send("hold-after-commit");
    await f.kit.until(() => count("commit-armed") > armed || undefined);
    written(writer.session.commands.setField(statusField, "ready"));
    await f.kit.until(() => count("commit-held") > heldWrites || undefined);
    const response = restore(token, restoredBy);
    await delay(300);
    await meanwhile();
    f.run.send("release-commit");
    return await response;
  }
  const markers = () => f.inspect(db => db.prepare("SELECT count(*) AS total FROM history_markers WHERE script = ? AND kind = 'before-restore'")
    .get(scriptId)?.total);
  async function latestMarker(token: string): Promise<RestoreMarker | undefined> {
    const response = await f.run.owner(`scripts/${scriptId}/history/v1`, {}, token);
    assert.equal(response.status, 200);
    const { cuts } = await response.json() as { cuts: { beforeRestore?: RestoreMarker }[] };
    return cuts.find(entry => entry.beforeRestore)?.beforeRestore;
  }
  return { writer, restore, held, markers, latestMarker };
}

test("an accepted offer hands the script over in one step and keeps the former owner as an editor", async t => {
  const f = await relayFixture(t);
  const avery = await f.account("Avery", 1), blake = await f.account("Blake", 1);
  const laptop = { ...await f.device(blake.path, blake), path: blake.path };
  const key = randomUUID();
  const { scriptId, owner, guest } = await f.hosted(avery, key);
  const live = await socketAuth(t, f.port, owner.token, scriptId);
  assert.deepEqual([live.result, live.reason], [2, "read-write"]);
  assert.equal(await f.outgoing(scriptId, owner.token), null);
  const made = await f.offered(scriptId, owner.token, blake);
  assert.deepEqual({ ...made, id: "", createdAt: 0, expiresAt: made.expiresAt - made.createdAt }, {
    id: "", scriptId, createdAt: 0, expiresAt: TRANSFER_OFFER_MS, status: "pending",
    from: { accountId: avery.accountId, displayName: "Avery" }, to: { accountId: blake.accountId, displayName: "Blake" }
  });
  assert.deepEqual(await f.outgoing(scriptId, owner.token), made);
  assert.deepEqual(await f.received(blake), [made]);
  assert.deepEqual(await f.received(avery), []);
  assert.equal((await f.call(`${blake.path}/transfer-offers`, avery.token)).status, 403);
  assert.equal((await f.decide(avery, made.id, "accept")).status, 404);

  const closed = once(live.socket, "close", { signal: t.signal });
  const answers = await Promise.all([f.decide(blake, made.id, "accept"), f.decide(laptop, made.id, "accept")]);
  assert.deepEqual(answers.map(response => response.status).sort(), [201, 409]);
  const winner = answers[0]?.ok ? blake : laptop;
  const issued = await f.accepted(answers[0]?.ok ? answers[0] : answers[1] as Response);
  await f.refused(answers[0]?.ok ? answers[1] as Response : answers[0] as Response, 409, "accepted");
  assert.equal(issued.scriptId, scriptId);
  assert.equal((await closed)[0], 4403);

  assert.equal(f.ownerOf(scriptId), blake.accountId);
  assert.equal((await f.head(scriptId, owner.token)).status, 403);
  assert.equal((await f.call(`scripts/${scriptId}/permissions`, owner.token)).status, 403);
  assert.equal((await socketAuth(t, f.port, owner.token, scriptId)).reason, "access-removed");
  f.inspect(db => {
    assert.deepEqual(db.prepare("SELECT account_id, access_level FROM script_members WHERE script_id = ?").all(scriptId)
      .map(row => ({ ...row })), [{ account_id: avery.accountId, access_level: "editor" }]);
    assert.deepEqual(db.prepare("SELECT account_id FROM invitations WHERE script = ? AND access_level = 'owner' AND revoked = 0")
      .all(scriptId).map(row => row.account_id), [blake.accountId]);
    assert.equal(db.prepare("SELECT status FROM transfer_offers WHERE id = ?").get(made.id)?.status, "accepted");
  });

  const editor = await f.exchange(avery, scriptId);
  assert.equal(editor.level, "editor");
  assert.equal((await socketAuth(t, f.port, editor.token, scriptId)).reason, "read-write");
  assert.equal((await f.head(scriptId, issued.token)).status, 204);
  assert.deepEqual(await f.exchange(winner, scriptId), { id: issued.id, token: issued.token, level: "owner" });
  const other = await f.exchange(winner === blake ? laptop : blake, scriptId);
  assert.equal(other.level, "owner");
  const people = await (await f.call(`scripts/${scriptId}/sharing-people`, issued.token)).json() as SharingPeople;
  assert.deepEqual(people.members.map(member => [member.displayName, member.level]), [["Avery", "editor"], ["Blake", "owner"]]);
  await f.refused(await f.decide(blake, made.id, "accept"), 409, "accepted");
  await f.refused(await f.decide(blake, made.id, "decline"), 409, "accepted");

  const replay = await f.create(avery, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { scriptId });
  assert.equal((await f.call(`creations/${key}`, avery.token, "DELETE")).status, 409);
  assert.equal((await f.head(scriptId, guest.token)).status, 204);
});

test("offers refuse unclaimed, self and unknown targets, and only the newest live offer can be answered", async t => {
  const f = await relayFixture(t);
  const avery = await f.account("Avery", 2), blake = await f.account("Blake", 1), casey = await f.account("Casey", null);
  await f.refused(await f.offer(NAME, f.kit.invitation().token, blake.accountId), 409, "not-claimed");
  const { scriptId, owner, guest } = await f.hosted(avery);
  const path = `scripts/${scriptId}/transfer-offer`;
  assert.equal((await f.offer(scriptId, guest.token, blake.accountId)).status, 403);
  assert.equal((await f.offer(scriptId, null, blake.accountId)).status, 401);
  await f.refused(await f.offer(scriptId, owner.token, avery.accountId), 409, "self-transfer");
  await f.refused(await f.offer(scriptId, owner.token, "nobody"), 409, "unknown-account");
  for (const body of [{}, { accountId: 7 }, { accountId: blake.accountId, extra: 1 }, { accountId: "bad id" }, [blake.accountId]]) {
    assert.equal((await f.call(path, owner.token, "PUT", body)).status, 400, JSON.stringify(body));
  }
  assert.equal(await f.outgoing(scriptId, owner.token), null);

  const first = await f.offered(scriptId, owner.token, blake);
  const second = await f.offered(scriptId, owner.token, casey);
  await f.refused(await f.decide(blake, first.id, "accept"), 409, "replaced");
  assert.deepEqual((await f.received(blake)).map(entry => entry.status), ["replaced"]);
  await f.refused(await f.decide(casey, second.id, "accept"), 403, "not-hosting");
  assert.equal((await f.outgoing(scriptId, owner.token))?.status, "pending");
  assert.equal((await f.decide(casey, second.id, "decline")).status, 204);
  assert.equal((await f.decide(casey, second.id, "decline")).status, 204);
  await f.refused(await f.decide(casey, second.id, "accept"), 409, "declined");
  assert.equal((await f.outgoing(scriptId, owner.token))?.status, "declined");

  const third = await f.offered(scriptId, owner.token, blake);
  assert.equal((await f.call(path, owner.token, "DELETE")).status, 204);
  assert.equal((await f.call(path, owner.token, "DELETE")).status, 404);
  await f.refused(await f.decide(blake, third.id, "accept"), 409, "cancelled");

  const fourth = await f.offered(scriptId, owner.token, blake);
  f.inspect(db => db.prepare("UPDATE transfer_offers SET expires_at = created_at + 1 WHERE id = ?").run(fourth.id));
  assert.equal((await f.outgoing(scriptId, owner.token))?.status, "expired");
  await f.refused(await f.decide(blake, fourth.id, "accept"), 409, "expired");
  assert.equal(f.inspect(db => db.prepare("SELECT status FROM transfer_offers WHERE id = ?").get(fourth.id)?.status), "expired");

  const fifth = await f.offered(scriptId, owner.token, blake);
  assert.equal((await f.decide(blake, randomUUID(), "accept")).status, 404);
  assert.equal((await f.decide(casey, fifth.id, "accept")).status, 404);
  assert.equal((await f.decide(blake, fifth.id, "accept", casey.path)).status, 403);
  assert.equal((await f.call(`${blake.path}/transfer-offers/${fifth.id}/accept`, null, "POST")).status, 403);
  assert.equal((await f.operator(`${blake.path}/hosting`, "PATCH", { canHost: true, maxScripts: 0 })).status, 204);
  await f.refused(await f.decide(blake, fifth.id, "accept"), 403, "hosting-limit");
  assert.equal((await f.operator(`${blake.path}/hosting`, "PATCH", { canHost: false, maxScripts: null })).status, 204);
  await f.refused(await f.decide(blake, fifth.id, "accept"), 403, "not-hosting");
  assert.equal(f.ownerOf(scriptId), avery.accountId);
  assert.equal((await f.head(scriptId, owner.token)).status, 204);
  assert.equal((await f.operator(`${blake.path}/hosting`, "PATCH", { canHost: true, maxScripts: 1 })).status, 204);
  await f.accepted(await f.decide(blake, fifth.id, "accept"));
  assert.equal(f.ownerOf(scriptId), blake.accountId);
});

test("the transfer routes answer cross-origin requests per route and only for allowlisted origins", async t => {
  const f = await relayFixture(t);
  const avery = await f.account("Avery", 1);
  const { scriptId, owner } = await f.hosted(avery);
  const preflight = (path: string, method: string, origin = ORIGIN) => f.run.owner(path, {
    method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization" }
  }, null);
  const routes = [
    { path: `scripts/${scriptId}/transfer-offer`, methods: "GET, PUT, DELETE", allowed: ["GET", "PUT", "DELETE"], refused: "POST" },
    { path: `scripts/${scriptId}/permissions`, methods: "GET, PUT", allowed: ["GET", "PUT"], refused: "DELETE" },
    { path: `${avery.path}/transfer-offers`, methods: "GET", allowed: ["GET"], refused: "POST" },
    { path: `${avery.path}/transfer-offers/${randomUUID()}/accept`, methods: "POST", allowed: ["POST"], refused: "GET" },
    { path: `${avery.path}/transfer-offers/${randomUUID()}/decline`, methods: "POST", allowed: ["POST"], refused: "DELETE" }
  ];
  for (const route of routes) {
    for (const method of route.allowed) {
      const answer = await preflight(route.path, method);
      assert.equal(answer.status, 204, `${route.path} ${method}`);
      assert.equal(answer.headers.get("Access-Control-Allow-Origin"), ORIGIN);
      assert.equal(answer.headers.get("Access-Control-Allow-Methods"), route.methods);
    }
    for (const answer of [await preflight(route.path, route.refused), await preflight(route.path, route.allowed[0] ?? "", "https://elsewhere.example")]) {
      assert.ok(!answer.ok, route.path);
      assert.equal(answer.headers.get("Access-Control-Allow-Origin"), null);
      assert.equal(answer.headers.get("Access-Control-Allow-Methods"), null);
    }
    for (const method of route.allowed) {
      const operatorPreflight = await f.run.owner(route.path, {
        method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization" }
      });
      const operatorCall = await f.run.owner(route.path, { method, headers: { Origin: ORIGIN } });
      for (const [kind, answer] of [["preflight", operatorPreflight], ["request", operatorCall]] as const) {
        assert.equal(answer.headers.get("Access-Control-Allow-Origin"), null, `operator ${kind} ${method} ${route.path}`);
        assert.equal(answer.headers.get("Access-Control-Allow-Methods"), null, `operator ${kind} ${method} ${route.path}`);
        await answer.body?.cancel();
      }
    }
  }
  const fromPage = await f.call(`scripts/${scriptId}/transfer-offer`, owner.token);
  assert.equal(fromPage.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const listed = await f.call(`${avery.path}/transfer-offers`, avery.token);
  assert.equal(listed.status, 200);
  assert.equal(listed.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  const fromOperator = await f.run.owner(`scripts/${scriptId}/transfer-offer`, { headers: { Origin: ORIGIN } });
  assert.equal(fromOperator.status, 200);
  assert.equal(fromOperator.headers.get("Access-Control-Allow-Origin"), null);
  const elsewhere = await f.run.owner(`${avery.path}/transfer-offers`, { headers: { Origin: "https://elsewhere.example" } }, avery.token);
  assert.equal(elsewhere.status, 403);
  assert.equal(elsewhere.headers.get("Access-Control-Allow-Origin"), null);
});

test("acceptance and the recipient's own creation race for the last hosting slot and exactly one wins", async t => {
  const f = await relayFixture(t);
  const avery = await f.account("Avery", 1), blake = await f.account("Blake", 1);
  const { scriptId, owner } = await f.hosted(avery);
  const made = await f.offered(scriptId, owner.token, blake);
  const [accept, create] = await Promise.all([f.decide(blake, made.id, "accept"), f.create(blake)]);
  if (accept.ok) {
    await f.accepted(accept);
    await f.refused(create, 409, "script-limit");
    assert.equal(f.ownerOf(scriptId), blake.accountId);
  } else {
    await f.refused(accept, 403, "hosting-limit");
    assert.equal(create.status, 200);
    const created = await create.json() as { owner: Credential; guest: Credential };
    f.kit.redact(created.owner.token, created.guest.token);
    assert.equal(f.ownerOf(scriptId), avery.accountId);
  }
  assert.equal(f.inspect(db => db.prepare("SELECT count(*) AS total FROM scripts WHERE owner_account_id = ? AND status IN ('pending', 'active')")
    .get(blake.accountId)?.total), 1);
});

test("delete, reset and restore re-check their authority whichever side of a handoff commits second", async t => {
  const f = await relayFixture(t, seed({}, 1));
  const avery = await f.account("Avery", 3), blake = await f.account("Blake", 3);
  const doomed = await f.hosted(avery);
  const late = await f.offered(doomed.scriptId, doomed.owner.token, blake);
  assert.equal((await f.call(`scripts/${doomed.scriptId}`, doomed.owner.token, "DELETE")).status, 204);
  await f.refused(await f.decide(blake, late.id, "accept"), 409, "revoked");
  assert.equal(f.ownerOf(doomed.scriptId), avery.accountId);

  const { scriptId, owner, guest } = await f.hosted(avery);
  const restoring = await restoreKit(f, scriptId, guest.token, owner.token);
  const handedOver = await restoring.held(owner.token, "Avery", async () => {
    await f.accepted(await f.decide(blake, (await f.offered(scriptId, owner.token, blake)).id, "accept"));
  });
  assert.equal(handedOver.status, 403);
  assert.equal(restoring.markers(), 0);
  await f.kit.until(() => restoring.writer.session.document().rows[0]?.status === "ready" || undefined);
  assert.equal(f.ownerOf(scriptId), blake.accountId);
  assert.equal((await restoring.restore(owner.token)).status, 403);
  assert.equal((await f.call(`scripts/${scriptId}/reset`, owner.token, "POST")).status, 403);
  assert.equal((await f.call(`scripts/${scriptId}`, owner.token, "DELETE")).status, 403);
  assert.equal(f.inspect(db => db.prepare("SELECT status FROM scripts WHERE name = ?").get(scriptId)?.status), "active");
  assert.equal(restoring.markers(), 0);
  const blakeOwner = await f.exchange(blake, scriptId);
  assert.equal((await f.call(`scripts/${scriptId}/reset`, blakeOwner.token, "POST")).status, 200);
  assert.equal((await f.call(`scripts/${scriptId}`, blakeOwner.token, "DELETE")).status, 204);
});

test("editors restore only through a verified account while the owner allows it, and the relay stamps who restored", async t => {
  const f = await relayFixture(t, seed({}, 1));
  const avery = await f.account("Avery", 1);
  const eden = await f.account("Eden", null), twin = await f.account("Eden", null), vale = await f.account("Vale", null);
  const { scriptId, owner, guest } = await f.hosted(avery);
  for (const [who, level] of [[eden, "editor"], [twin, "editor"], [vale, "viewer"]] as const) {
    assert.equal((await f.call(`scripts/${scriptId}/sharing-people`, owner.token, "PATCH", ["member", who.accountId, level])).status, 200);
  }
  const editor = await f.exchange(eden, scriptId), sameName = await f.exchange(twin, scriptId), viewer = await f.exchange(vale, scriptId);
  assert.deepEqual([editor.level, sameName.level, viewer.level], ["editor", "editor", "viewer"]);
  const permissions = `scripts/${scriptId}/permissions`;
  const switches = (change: unknown) => f.call(permissions, owner.token, "PUT", change);
  const current = async () => await (await f.call(permissions, owner.token)).json() as ScriptPermissions;
  async function abilities(token: string) {
    const response = await f.run.owner(`scripts/${scriptId}/history/v1`, {}, token);
    assert.equal(response.status, 200);
    const { canName, canRestore } = await response.json() as { canName: boolean; canRestore: boolean };
    return [canName, canRestore];
  }
  for (const editorsCanName of [false, true]) {
    for (const editorsCanRestore of [false, true]) {
      assert.equal((await switches({ editorsCanName, editorsCanRestore })).status, 204);
      assert.deepEqual(await current(), { editorsCanName, editorsCanRestore });
      const label = `naming=${editorsCanName} restore=${editorsCanRestore}`;
      assert.deepEqual(await abilities(owner.token), [true, true], label);
      assert.deepEqual(await abilities(editor.token), [editorsCanName, editorsCanRestore], label);
      assert.deepEqual(await abilities(guest.token), [editorsCanName, false], label);
      assert.deepEqual(await abilities(viewer.token), [false, false], label);
    }
  }
  assert.equal((await switches({ editorsCanName: false })).status, 204);
  assert.deepEqual(await current(), { editorsCanName: false, editorsCanRestore: true });
  for (const invalid of [{}, { editorsCanRestore: "yes" }, { editorsCanRestore: true, other: 1 }, null]) {
    assert.equal((await switches(invalid)).status, 400, JSON.stringify(invalid));
  }
  assert.equal((await f.call(permissions, guest.token, "PUT", { editorsCanRestore: false })).status, 403);
  assert.equal((await f.call(permissions, editor.token, "PUT", { editorsCanRestore: false })).status, 403);
  assert.deepEqual(await current(), { editorsCanName: false, editorsCanRestore: true });

  const restoring = await restoreKit(f, scriptId, guest.token, owner.token);
  assert.equal((await restoring.restore(guest.token, "Guest")).status, 403);
  assert.equal((await restoring.restore(viewer.token, "Viewer")).status, 403);
  const revoked = await restoring.held(editor.token, "%E0%A4%A", async () => {
    assert.equal((await switches({ editorsCanRestore: false })).status, 204);
  });
  assert.equal(revoked.status, 403);
  assert.equal(restoring.markers(), 0);
  await f.kit.until(() => restoring.writer.session.document().rows[0]?.status === "ready" || undefined);
  assert.equal(restoring.writer.session.document().rows[0]?.status, "ready");

  assert.equal((await switches({ editorsCanRestore: true })).status, 204);
  const response = await restoring.restore(editor.token, "Mallory");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: "restored" });
  await f.kit.until(() => restoring.writer.session.document().rows[0]?.status === "todo" || undefined);
  assert.equal(restoring.markers(), 1);
  const mine = await restoring.latestMarker(editor.token);
  assert.deepEqual({ ...mine }, { ...mine, targetSequence: 1, restoredBy: "Eden", restoredByYou: true });
  assert.deepEqual({ ...await restoring.latestMarker(sameName.token) }, { ...mine, restoredByYou: false });
  assert.deepEqual({ ...await restoring.latestMarker(owner.token) }, { ...mine, restoredByYou: false });
  const anonymous = await restoring.latestMarker(guest.token);
  assert.equal(anonymous?.restoredBy, "Eden");
  assert.equal(anonymous !== undefined && "restoredByYou" in anonymous, false);

  assert.equal((await f.call(`scripts/${scriptId}/password`, owner.token, "PUT", { password: "Shared password" })).status, 204);
  const exchanged = await f.call(`scripts/${scriptId}/password-exchange`, guest.token, "POST", { password: "Shared password" });
  assert.equal(exchanged.status, 200);
  const { token: deviceToken } = await exchanged.json() as { token: string };
  f.kit.redact(deviceToken);
  assert.deepEqual(await abilities(deviceToken), [false, false]);
  assert.equal((await switches({ editorsCanName: true })).status, 204);
  assert.deepEqual(await abilities(deviceToken), [true, false]);
});

test("v16 storage backs up before gaining transfer offers, and backup, isolated restore and purge keep offers consistent", async t => {
  const kit = serverHarness(t);
  const state = kit.seed();
  {
    using old = openWriter(kit.directory);
    removeTransferSchema(old);
    old.exec("PRAGMA user_version=16");
    assert.equal(verifyDatabase(old), 16);
  }
  assert.throws(() => openWriter(kit.directory).close(), /v16 must be backed up/);
  const upgrade = kit.launch({}, new URL("./server-process.ts", import.meta.url));
  await upgrade.port();
  await upgrade.stop("clean");
  const schema = (db: DatabaseSync) => db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name").all();
  {
    using upgraded = new DatabaseSync(join(kit.directory, DB_NAME), { readOnly: true });
    using fresh = openWriter(join(kit.directory, "fresh"));
    assert.equal(verifyDatabase(upgraded), 17);
    assert.deepEqual(schema(upgraded), schema(fresh));
  }
  const [bundle] = readdirSync(join(kit.directory, "backups"));
  assert.ok(bundle);
  const isolatedOld = join(kit.directory, "isolated-v16");
  await restoreRelay(join(kit.directory, "backups", bundle), isolatedOld);
  {
    using restored = new DatabaseSync(join(isolatedOld, DB_NAME), { readOnly: true });
    assert.equal(verifyDatabase(restored), 16);
  }
  {
    using reopened = openWriter(isolatedOld, 16);
    assert.equal(verifyDatabase(reopened), 17);
  }

  using db = openWriter(kit.directory);
  const access = scriptAccess(db);
  const transfers = ownershipTransfers(db, access);
  const accounts = relayAccounts(db, access, transfers);
  function enrolled(displayName: string, maxScripts: number) {
    const { accountId } = accounts.create(displayName);
    assert.equal(accounts.setHosting(accountId, true, maxScripts), "updated");
    const code = accounts.mintEnrolment(accountId, null);
    assert.ok(code && code !== "limit");
    const device = accounts.enrol(code.code, "Desk");
    assert.ok(device);
    kit.redact(code.code, device.token);
    return device;
  }
  const avery = enrolled("Avery", 2), blake = enrolled("Blake", 2);
  const { scriptId, owner, guest } = await access.create("transfer-backup", state, Buffer.from(contentHash(state), "hex"),
    undefined, () => ({ ...avery, maxScripts: 2 }));
  assert.ok(owner && guest);
  kit.redact(owner.token, guest.token);
  assert.equal(access.setPermissions(scriptId, owner.token, { editorsCanRestore: true }), true);
  const cancelled = transfers.create(scriptId, owner.token, blake.accountId);
  assert.ok(typeof cancelled === "object");
  assert.equal(transfers.cancel(scriptId, owner.token), "cancelled");
  const pending = transfers.create(scriptId, owner.token, blake.accountId);
  assert.ok(typeof pending === "object");

  const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
  const copyPath = join(kit.directory, "verification.sqlite");
  await backup(db, copyPath);
  {
    using copy = new DatabaseSync(copyPath);
    verifyCopy(db, copy);
    copy.exec("BEGIN");
    copy.prepare("UPDATE transfer_offers SET status = 'revoked', resolved_at = 1 WHERE id = ?").run(pending.id);
    assert.throws(() => verifyCopy(db, copy), /transfer offers differ/);
    copy.exec("ROLLBACK");
  }
  const isolated = join(kit.directory, "isolated");
  await restoreRelay(archive, isolated);
  {
    using restored = openWriter(isolated);
    assert.equal(verifyDatabase(restored), 17);
    const statuses = new Map(restored.prepare("SELECT id, status FROM transfer_offers").all().map(row => [row.id, row.status]));
    assert.deepEqual(statuses, new Map([[cancelled.id, "cancelled"], [pending.id, "revoked"]]));
    assert.deepEqual({ ...restored.prepare("SELECT owner_account_id, editors_can_restore FROM scripts WHERE name = ?").get(scriptId) },
      { owner_account_id: avery.accountId, editors_can_restore: 1 });
    const restoredAccess = scriptAccess(restored);
    const restoredAccounts = relayAccounts(restored, restoredAccess);
    const code = restoredAccounts.mintEnrolment(blake.accountId, null);
    assert.ok(code && code !== "limit");
    const device = restoredAccounts.enrol(code.code, "New desk");
    assert.ok(device);
    kit.redact(code.code, device.token);
    assert.equal(restoredAccounts.acceptTransfer(device.token, blake.accountId, pending.id), "revoked");
    assert.equal(restored.prepare("SELECT owner_account_id FROM scripts WHERE name = ?").get(scriptId)?.owner_account_id, avery.accountId);
  }
  assert.equal(db.prepare("SELECT status FROM transfer_offers WHERE id = ?").get(pending.id)?.status, "pending");
  assert.equal(access.deleteScript(scriptId), true);
  assert.equal(db.prepare("SELECT status FROM transfer_offers WHERE id = ?").get(pending.id)?.status, "revoked");
  assert.equal(accounts.acceptTransfer(blake.token, blake.accountId, pending.id), "revoked");
  mkdirSync(join(kit.directory, "pictures"), { recursive: true });
  purgeDeletedScripts(db, kit.directory)({ script: scriptId }, false);
  assert.equal(db.prepare("SELECT count(*) AS total FROM transfer_offers WHERE script_id = ?").get(scriptId)?.total, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
