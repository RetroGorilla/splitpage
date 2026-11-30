import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { request } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createDocFromSnapshot, decodeSnapshotV2 } from "yjs";
import type { createRelayOwner as RelayOwner, createShareCreations as ShareCreations } from "../../../../desktop/relay-owner.ts";
import type { createNativeReplicaFiles as ReplicaFiles } from "../../../../desktop/native-replica-files.ts";
import { createShareAttempt } from "../../../../src/application/collaboration/share.ts";
import type { ShareAttemptPorts } from "../../../../src/application/collaboration/share.ts";
import { readNativeOnce } from "../../../../src/adapters/collab/native/reader.ts";
import { declareNativeRoots } from "../../../../src/adapters/collab/native/roots.ts";
import { sharedHistoryHttp } from "../../../../src/adapters/collab/native/version-http.ts";
import { buildSplitpageFile } from "../../../../src/adapters/formats/project-file.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { createMemoryBackend, intern, persist, setBackend } from "../../../../src/adapters/storage/02c-blobs.ts";
import { createOperations } from "../../../../src/application/session/operation.ts";
import { exportDocumentOf } from "../../../../src/bootstrap/wiring/export-capture.ts";
import { sharedSession } from "../../../../src/bootstrap/wiring/session-owner.ts";
import { enterCreatedSharedScript } from "../../../../src/bootstrap/wiring/shared-entry.ts";
import type { SharedSwitchOutcome } from "../../../../src/bootstrap/wiring/shared-session.ts";
import { enterSharedDocument } from "../../../../src/core/migrate.ts";
import { bootApp, closeApp } from "../../../../src/test/_app-boot.mjs";
import { seedRelaySession } from "./relay-harness.ts";
import { appendText, contentHash, ORIGIN, serverHarness, storedText } from "./server-harness.ts";
import type { CreatedScript } from "../../../../collab-server/access.ts";
import { DB_NAME } from "../../../../collab-server/storage.ts";
import { desktopTestCipher, replicasAt } from "./desktop-local-store-fixture.ts";
import { seedReplica, STORE_OPTIONS } from "./local-store-fixture.ts";
import * as passwordPolicy from "../../../../shared/link-password.ts";
import * as transfer from "../../../../shared/collaboration-transfer.ts";

const require = createRequire(import.meta.url);
const { createRelayOwner, createShareCreations }: {
  createRelayOwner: typeof RelayOwner; createShareCreations: typeof ShareCreations
} = require("../../../../desktop/relay-owner.ts");
const { createNativeReplicaFiles }: { createNativeReplicaFiles: typeof ReplicaFiles } = require("../../../../desktop/native-replica-files.ts");

async function hostedFixture(t: TestContext) {
  const relay = serverHarness(t);
  const bytes = Buffer.from(relay.seed());
  const run = relay.launch({ SPLITPAGE_DEPLOYMENT_ID: "local" });
  const port = await run.port();
  const json = (path: string, method: string, data: object, token?: string) =>
    run.owner(path, { method, headers: { Origin: ORIGIN }, body: JSON.stringify(data) }, token);
  async function enrol() {
    const account = await json("accounts", "POST", { displayName: "Hosted scripts" });
    assert.equal(account.status, 201);
    const { accountId } = await account.json() as { accountId: string };
    const mint = await run.owner(`accounts/${accountId}/enrolments`, { method: "POST" });
    assert.equal(mint.status, 201);
    const { code } = await mint.json() as { code: string };
    relay.redact(code);
    const response = await run.owner("accounts/enrol", {
      method: "POST", headers: { Origin: ORIGIN }, body: JSON.stringify({ code })
    }, null);
    assert.equal(response.status, 201);
    const { token, deviceId } = await response.json() as { token: string; deviceId: string };
    relay.redact(token);
    return { accountId, token, deviceId };
  }
  const setGrant = (accountId: string, grant: object, token?: string) => json(`accounts/${accountId}/hosting`, "PATCH", grant, token);
  const grant = (accountId: string, maxScripts: number) => setGrant(accountId, { canHost: true, maxScripts });
  const headers = (id: string, hash = contentHash(bytes)) => ({ "Idempotency-Key": id, "Splitpage-Content-SHA256": hash });
  function create(id: string, token: string, password?: string, hash?: string, snapshot = bytes) {
    const size = Buffer.alloc(2);
    const encoded = Buffer.from(password ?? "");
    size.writeUInt16BE(encoded.length);
    return run.owner("scripts", {
      method: "POST",
      headers: { ...headers(id, hash), ...(password !== undefined && { "Content-Type": passwordPolicy.PASSWORD_SHARE_TYPE }) },
      body: password === undefined ? snapshot : Buffer.concat([size, encoded, snapshot])
    }, token);
  }
  async function created(response: Response) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Splitpage-Deployment"), "local");
    const { scriptId, owner, guest, passwordRequired } = await response.json() as CreatedScript;
    assert.equal(typeof scriptId, "string");
    if (!owner || !guest) assert.fail("Hosted creation did not issue both credentials");
    relay.redact(owner.token, guest.token);
    return { scriptId, owner, guest, passwordRequired };
  }
  return { relay, run, port, bytes, enrol, setGrant, grant, headers, create, created };
}

test("host grants require operator authority and an explicit cap, including zero", async t => {
  const f = await hostedFixture(t);
  const account = await f.enrol();
  const other = await f.enrol();
  assert.equal((await f.create("no-grant", account.token)).status, 403);
  for (const maxScripts of [undefined, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal((await f.setGrant(account.accountId, { canHost: true, maxScripts })).status, 400);
  }
  assert.equal((await f.grant(account.accountId, 0)).status, 204);
  assert.equal((await f.create("zero", account.token)).status, 409);
  assert.equal((await f.grant(other.accountId, 1)).status, 204);
  assert.equal((await f.setGrant(account.accountId, { canHost: true, maxScripts: 1 }, other.token)).status, 403);
  {
    using db = new DatabaseSync(join(f.relay.directory, DB_NAME));
    db.prepare("INSERT INTO scripts (name, status, owner_account_id) VALUES ('pending-hosted', 'pending', ?)").run(other.accountId);
  }
  assert.equal((await f.create("counts-pending", other.token)).status, 409);
  assert.equal((await f.run.owner("scripts", {}, other.token)).status, 401);
  const operator = await f.run.createScriptWithCredentials("zero", f.bytes);
  assert.ok(operator.owner && operator.guest);
  assert.equal((await f.run.owner("purge", { method: "POST" }, other.token)).status, 401);
  assert.equal((await f.run.owner(`scripts/${operator.scriptId}/invitations`, { method: "POST" }, other.token)).status, 401);
});

test("hosted creations serialize the last slot and recover lost responses at cap", async t => {
  const f = await hostedFixture(t);
  const account = await f.enrol();
  assert.equal((await f.grant(account.accountId, 1)).status, 204);
  const attempts = ["first", "second"];
  const responses = await Promise.all(attempts.map(id => f.create(id, account.token, "Share password")));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const index = responses.findIndex(response => response.ok);
  const id = attempts[index];
  const successful = responses[index];
  assert.ok(id && successful);
  const initial = await f.created(successful);
  const recovered = await f.created(await f.create(id, account.token, "Share password"));
  assert.equal(recovered.scriptId, initial.scriptId);
  assert.equal(recovered.passwordRequired, true);
  assert.equal(recovered.owner.token !== initial.owner.token && recovered.guest.token !== initial.guest.token, true);
  assert.equal((await f.create(id, account.token, "Different password")).status, 409);
  assert.equal((await f.create(id, account.token, "Share password", "a".repeat(64))).status, 409);
  assert.equal((await f.create("hash-mismatch", account.token, undefined, "a".repeat(64))).status, 422);
  const beforeReduction = f.relay.copy(f.port, undefined, recovered.scriptId, recovered.owner.token);
  await f.relay.until(() => (beforeReduction.relay.status().firstSyncDone && beforeReduction.text() === "word") || undefined);
  beforeReduction.close();
  assert.equal((await f.grant(account.accountId, 0)).status, 204);
  const head = (token: string) => f.run.owner(`scripts/${recovered.scriptId}/link`, { method: "HEAD" }, token);
  assert.equal((await head(initial.owner.token)).status, 403);
  assert.equal((await head(account.token)).status, 403);
  assert.equal((await head(recovered.owner.token)).status, 204);
  assert.equal((await head(recovered.guest.token)).status, 428);
  const used = await f.create(id, account.token, "Share password");
  assert.equal(used.status, 200);
  const usedPayload = await used.json() as CreatedScript;
  assert.equal(usedPayload.scriptId === recovered.scriptId && Object.keys(usedPayload).length === 1, true);
  const exchanged = await f.run.owner(`scripts/${recovered.scriptId}/account-credential`, {
    method: "POST", headers: { Origin: ORIGIN }, body: "{}"
  }, account.token);
  assert.equal(exchanged.status, 201);
  const { token, level } = await exchanged.json() as { token: string; level: string };
  f.relay.redact(token);
  assert.equal(level === "owner" && token === recovered.owner.token, true);
  const copy = f.relay.copy(f.port, undefined, recovered.scriptId, token);
  await f.relay.until(() => {
    assert.equal(copy.events.some(event => event.kind === "authentication-failed"), false, "cap zero must allow reconnect");
    return (copy.relay.status().firstSyncDone && copy.text() === "word") || undefined;
  });
  appendText(copy.session, " after lowering the cap", 4);
  const editedText = "word after lowering the cap";
  await f.relay.until(() => storedText(f.relay.directory, recovered.scriptId) === editedText || undefined);
  const history = sharedHistoryHttp(`http://127.0.0.1:${f.port}`, recovered.scriptId, token);
  const { cuts } = await history.list(t.signal);
  const latest = Math.max(0, ...cuts.flatMap(cut => cut.kind === "legacy" ? [] : [cut.sequence]));
  assert.ok(latest > 0);
  const marker = await history.read(latest, t.signal);
  const snapshot = createDocFromSnapshot(copy.session.ydoc, decodeSnapshotV2(marker));
  try {
    await bootApp();
    const state = readNativeOnce(declareNativeRoots(snapshot), reader => reader.document());
    const exported = parseSplitpageFile(buildSplitpageFile(exportDocumentOf(state)));
    assert.equal(enterSharedDocument(exported).rows[0]?.audioText, editedText);
  } finally {
    closeApp();
    snapshot.destroy();
  }
  copy.close();
  assert.equal((await f.setGrant(account.accountId, { canHost: false, maxScripts: null })).status, 204);
  assert.equal((await f.create(id, account.token, "Share password")).status, 403);
  assert.equal((await head(recovered.owner.token)).status, 204);
  assert.equal((await f.run.owner(`accounts/${account.accountId}/devices/${account.deviceId}`, { method: "DELETE" })).status, 204);
  assert.equal((await head(recovered.owner.token)).status, 403);
});

test("same-key retries and abandon stay in the authenticated creator's namespace", async t => {
  const f = await hostedFixture(t);
  const first = await f.enrol();
  const second = await f.enrol();
  for (const { accountId } of [first, second]) assert.equal((await f.grant(accountId, 1)).status, 204);
  const id = "same-key";
  const same = await Promise.all([f.create(id, first.token, "Password"), f.create(id, first.token, "Password")]);
  const [a, retry] = await Promise.all(same.map(f.created));
  assert.ok(a && retry);
  assert.equal(a.scriptId, retry.scriptId);
  assert.equal(a.owner.token !== retry.owner.token, true);
  const abandon = (token?: string) => f.run.owner(`creations/${id}`, { method: "DELETE" }, token);
  assert.equal((await abandon(second.token)).status, 404);
  assert.equal((await abandon()).status, 404);
  const b = await f.created(await f.create(id, second.token));
  const operator = await f.run.createScriptWithCredentials(id, f.bytes);
  assert.equal(new Set([a.scriptId, b.scriptId, operator.scriptId]).size, 3);
  assert.equal((await abandon(second.token)).status, 204);
  assert.equal((await abandon(first.token)).status, 204);
  assert.equal((await f.create("replacement", first.token)).status, 200);
  assert.equal((await f.run.owner(`scripts/${operator.scriptId}/link`, { method: "HEAD" }, operator.owner?.token)).status, 204);
});

test("revoking the creating device while the request body is incomplete prevents creation", async t => {
  const f = await hostedFixture(t);
  const account = await f.enrol();
  assert.equal((await f.grant(account.accountId, 1)).status, 204);
  const before = await (await f.run.owner("scripts")).json();
  const upload = request(`http://127.0.0.1:${f.port}/api/scripts`, {
    method: "POST", headers: { ...f.headers("revoked"), Authorization: `Bearer ${account.token}`,
      Expect: "100-continue", "Content-Length": f.bytes.length }
  });
  try {
    const continued = once(upload, "continue", { signal: t.signal });
    upload.flushHeaders();
    await continued;
    upload.write(f.bytes.subarray(0, 1));
    assert.equal((await f.run.owner(`accounts/${account.accountId}/devices/${account.deviceId}`, { method: "DELETE" })).status, 204);
    const received = once(upload, "response", { signal: t.signal });
    upload.end(f.bytes.subarray(1));
    const [response] = await received;
    response.resume();
    assert.equal(response.statusCode, 403);
    assert.deepEqual(await (await f.run.owner("scripts")).json(), before);
  } finally { upload.destroy(); }
});

function deferred() {
  let resolve!: () => void;
  const ready = new Promise<void>(done => { resolve = done; });
  return { ready, resolve };
}

async function fixture(t: TestContext, enter?: ShareAttemptPorts["enter"]) {
  const relay = serverHarness(t);
  const secret = randomBytes(32).toString("base64url");
  const run = relay.launch({ SPLITPAGE_MANAGEMENT_SECRET: secret, SPLITPAGE_DEPLOYMENT_ID: "local" });
  const port = await run.port();
  const address = "http://127.0.0.1:" + port;
  const directory = await mkdtemp(join(tmpdir(), "splitpage-share-creation-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const keystore = desktopTestCipher(randomBytes(32));
  let offline = false, loseReply = false, mismatchPassword = false;
  let responseGate: { received: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const creates: { id: string; hash: string; scriptId: string; owner: string | undefined; guest: string | undefined }[] = [];
  const abandons: { id: string; status: number }[] = [];
  const owner = createRelayOwner(directory, {
    isEncryptionAvailable: () => true, decryptString: keystore.decrypt, encryptString: keystore.encrypt
  }, passwordPolicy, async (url, init) => {
    if (offline) throw new Error("Offline");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("Authorization") === "Bearer " + secret, true);
    const response = await fetch(url, init);
    if (init?.method === "POST" && response.ok) {
      const { scriptId, owner, guest } = await response.clone().json() as {
        scriptId: string; owner?: { token: string }; guest?: { token: string }
      };
      const id = headers.get("Idempotency-Key"), hash = headers.get("Splitpage-Content-SHA256");
      assert.ok(id && hash);
      creates.push({ id, hash, scriptId, owner: owner?.token, guest: guest?.token });
      if (responseGate) {
        responseGate.received.resolve();
        await responseGate.release.ready;
      }
      if (loseReply) {
        await response.body?.cancel();
        throw new Error("Reply lost");
      }
      if (mismatchPassword) {
        const creation = await response.json() as Record<string, unknown>;
        Reflect.deleteProperty(creation, "passwordRequired");
        return Response.json(creation, { headers: response.headers });
      }
    } else if (init?.method === "DELETE") {
      const id = new URL(String(url)).pathname.split("/").at(-1);
      assert.ok(id);
      abandons.push({ id, status: response.status });
    }
    return response;
  }, true);
  assert.equal(owner.save(address, secret), "saved");
  const files = createNativeReplicaFiles(directory);
  const start = () => createShareCreations(directory, owner, files.remove, transfer);
  const main = start();
  const journal = async () => JSON.parse(await readFile(join(directory, "relay-owner-shares.json"), "utf8")) as {
    pending: { creationId: string; contentHash: string; replica?: string }[]; abandon: Record<string, string[]>;
  };
  const replicaStore = () => replicasAt(directory, undefined, keystore).window().store;
  const source = seedRelaySession();
  t.after(() => source.close());
  let epoch = 1, generation = 0, held = false;
  let entered = 0, refuseEntry = false;
  const operations = createOperations({
    session: { epoch: () => epoch, generation: () => generation },
    document: { id: () => source.document().docId },
    destination: { identity: () => directory, generation: () => 0 }
  });
  const workflow = createShareAttempt({
    operations, generation: () => generation, current: () => enterSharedDocument(source.document()),
    hold: () => { held = true; return () => { held = false; }; },
    snapshot: () => source.encodeState(), hash: async bytes => contentHash(bytes),
    newId: randomUUID,
    relay: {
      create: (...args) => main.create("tab", ...args),
      abandon: id => main.abandon("tab", id),
      complete: id => main.complete("tab", id)
    },
    link: created => created.address + "/?join=" + created.scriptId + "#" + created.guest,
    async enter(created, bytes, owns, release, complete) {
      assert.equal(held && owns() && contentHash(bytes) === creates.at(-1)?.hash, true);
      if (enter) return enter(created, bytes, owns, release, complete);
      if (refuseEntry) return false;
      const name = created.deployment + "/" + created.scriptId;
      const copy = await replicaStore().open(name, STORE_OPTIONS);
      assert.equal(copy.kind, "opened");
      assert.ok(copy.membership);
      await copy.membership.join({ token: created.owner, role: "owner", guestLinkToken: created.guest });
      copy.session.close();
      await copy.closed;
      entered++;
      return complete();
    }
  });
  return {
    address, port, relay, creates, abandons, source, main, replicaStore, journal, start, directory,
    scripts: async () => (await run.owner("scripts", {}, secret)).json() as Promise<{ id: string; status: string }[]>,
    share: (signal = new AbortController().signal, password?: string) => workflow.share(address, signal, () => {}, password),
    entered: () => entered,
    hold: () => held,
    loseReply(value: boolean) { loseReply = value; },
    mismatchPassword(value: boolean) { mismatchPassword = value; },
    offline(value: boolean) { offline = value; },
    refuseEntry(value: boolean) { refuseEntry = value; },
    edit() { appendText(source, "Revised ", 0); generation++; },
    switchDocument() { epoch++; },
    pauseReply() {
      const previous = responseGate = { received: deferred(), release: deferred() };
      return { received: previous.received.ready, release() { responseGate = undefined; previous.release.resolve(); } };
    }
  };
}

test("sharing uploads pictures from the original in the background and clears the save status", { timeout: 20_000 }, async t => {
  const releasePut = deferred();
  Reflect.set(globalThis, "SPLITPAGE_COLLAB_UI", true);
  try {
    await bootApp();
    window.Element.prototype.scrollBy = () => {};
    window.Element.prototype.scrollIntoView = () => {};
    setBackend({ ...createMemoryBackend(), persistent: true });
    const f = await fixture(t, (created, state, owns, release, complete) => enterCreatedSharedScript({
      deployment: created.deployment,
      script: created.scriptId,
      relayUrl: "ws://" + new URL(created.address).host,
      created: { state, membership: { token: created.owner, role: "owner", guestLinkToken: created.guest }, complete }
    }, { owns, release }));
    const png = Uint8Array.from(Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z7cAAAAASUVORK5CYII=", "base64"
    ));
    const picture = intern(png);
    assert.ok(picture);
    assert.deepEqual(await persist([picture.sha256]), []);
    const row = f.source.document().rows[0];
    assert.ok(row);
    assert.equal(f.source.commands.setField({ kind: "gallery", id: row.id }, { imageRef: picture }).kind, "written");

    const realFetch = globalThis.fetch;
    let putStarted = false;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "PUT" && String(input).endsWith("/pictures/" + picture.sha256)) {
        putStarted = true;
        await releasePut.ready;
      }
      return realFetch(input, init);
    });
    const saveButton = document.getElementById("btn-save");
    assert.ok(saveButton);
    const waitForStatus = async (label: string, state: string) => {
      for (let i = 0; i < 400 && (!putStarted || saveButton.textContent !== label); i++) {
        await delay(10, undefined, { signal: t.signal });
      }
      assert.equal(putStarted, true);
      assert.equal(saveButton.textContent, label);
      assert.equal(saveButton.getAttribute("data-state"), state);
    };
    assert.equal((await f.share()).kind, "shared");
    await waitForStatus("Saved on this device · uploading pictures", "pending");
    releasePut.resolve();
    await waitForStatus("Saved to server", "ok");
    const created = f.creates[0];
    assert.ok(created?.guest);
    const response = await realFetch(f.address + "/api/scripts/" + created.scriptId + "/pictures/" + picture.sha256, {
      headers: { Authorization: "Bearer " + created.guest }
    });
    assert.equal(response.status, 200);
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), png);
  } finally {
    releasePut.resolve();
    try {
      if (sharedSession()) {
        const { __sharedTest } = window as unknown as { __sharedTest: { leave: () => Promise<SharedSwitchOutcome> } };
        assert.deepEqual(await __sharedTest.leave(), { ok: true });
      }
    } finally {
      Reflect.deleteProperty(globalThis, "SPLITPAGE_COLLAB_UI");
      closeApp();
    }
  }
});

test("startup quarantines invalid share journals and allows a fresh share", async t => {
  const f = await fixture(t);
  const journalFile = join(f.directory, "relay-owner-shares.json");
  const malformed = ["{", "null", "{}", '{"pending":[{"replica":"../outside"}],"abandon":{}}',
    '{"pending":[],"abandon":{"bad":["creation"]}}'];
  for (const raw of malformed) {
    await writeFile(journalFile, raw);
    await f.start().recover();
  }
  const backups = (await readdir(f.directory)).filter(name => name.startsWith("relay-owner-shares.json.corrupt-"));
  assert.equal(backups.length, malformed.length);
  assert.deepEqual((await Promise.all(backups.map(name => readFile(join(f.directory, name), "utf8")))).sort(), malformed.sort());
  assert.equal((await f.share()).kind, "shared");
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
});

test("lost share reply with unchanged content reuses the id and snapshot and keeps fresh owner and guest credentials", async t => {
  const f = await fixture(t);
  f.loseReply(true);
  assert.deepEqual(await f.share(), { kind: "unreachable" });
  f.loseReply(false);
  const shared = await f.share();
  assert.equal(shared.kind, "shared");
  const [first, second] = f.creates;
  assert.ok(first && second);
  assert.equal(first.id === second.id && first.hash === second.hash && first.scriptId === second.scriptId, true);
  assert.equal(first.owner !== second.owner && first.guest !== second.guest, true);
  assert.equal(shared.link.endsWith("#" + second.guest), true);
  assert.ok(second.owner && second.guest);
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
  const copy = await f.replicaStore().open("local/" + second.scriptId, STORE_OPTIONS);
  assert.equal(copy.kind, "opened");
  try {
    const membership = await copy.membership?.record();
    assert.equal(membership?.role === "owner" && membership.token === second.owner && membership.guestLinkToken === second.guest, true);
  } finally { copy.session.close(); await copy.closed; }
});

test("a share with the wrong password acknowledgement is abandoned and a retry uses a fresh creation id", async t => {
  const f = await fixture(t);
  const password = "Share acknowledgement";
  f.mismatchPassword(true);
  assert.deepEqual(await f.share(undefined, password), { kind: "password-mismatch" });
  const first = f.creates[0];
  assert.ok(first);
  assert.deepEqual(f.abandons, [{ id: first.id, status: 204 }]);
  assert.equal((await f.scripts()).find(script => script.id === first.scriptId)?.status, "deleted");
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
  assert.equal(f.entered(), 0);
  f.mismatchPassword(false);
  assert.equal((await f.share(undefined, password)).kind, "shared");
  assert.notEqual(f.creates[1]?.id, first.id);
  assert.equal(f.entered(), 1);
});

test("an unchanged script can also retry after a refused local handoff", async t => {
  const f = await fixture(t);
  f.refuseEntry(true);
  assert.equal((await f.share()).kind, "failed");
  assert.equal(f.entered(), 0);
  assert.deepEqual(f.abandons, []);
  f.refuseEntry(false);
  assert.equal((await f.share()).kind, "shared");
  const [first, second] = f.creates;
  assert.ok(first && second);
  assert.equal(first.id === second.id && first.hash === second.hash && first.scriptId === second.scriptId, true);
  assert.equal(first.owner !== second.owner && first.guest !== second.guest, true);
});

for (const touched of [false, true]) test("lost reply then edit shares revised bytes with prior creation touched=" + touched, async t => {
  const f = await fixture(t);
  f.loseReply(true);
  assert.equal((await f.share()).kind, "unreachable");
  const first = f.creates[0];
  assert.ok(first);
  if (touched) {
    const visitor = f.relay.copy(f.port, undefined, first.scriptId, first.guest);
    await f.relay.until(() => visitor.relay.status().firstSyncDone ? true : undefined);
    visitor.close();
  }
  f.edit();
  f.loseReply(false);
  assert.equal((await f.share()).kind, "shared");
  const second = f.creates[1];
  assert.ok(second);
  assert.equal(first.id !== second.id && first.hash !== second.hash && first.scriptId !== second.scriptId, true);
  assert.deepEqual(f.abandons, [{ id: first.id, status: touched ? 409 : 204 }]);
  assert.match(storedText(f.relay.directory, second.scriptId) ?? "", /^Revised /);
  const scripts = await f.scripts();
  assert.equal(scripts.find(item => item.id === first.scriptId)?.status, touched ? "active" : "deleted");
});

for (const operation of ["edit", "switch", "cancel"] as const) test("share upload attaches to nothing after " + operation, async t => {
  const f = await fixture(t);
  const gate = f.pauseReply();
  const cancel = new AbortController();
  const sharing = f.share(cancel.signal);
  try {
    await gate.received;
    assert.equal(f.hold(), true);
    if (operation === "edit") f.edit();
    if (operation === "switch") f.switchDocument();
    if (operation === "cancel") cancel.abort();
  } finally { gate.release(); }
  assert.equal((await sharing).kind, operation === "cancel" ? "cancelled" : "document-changed");
  assert.equal(f.entered(), 0);
  assert.equal(f.hold(), false);
  assert.deepEqual(f.abandons, [{ id: f.creates[0]?.id, status: 204 }]);
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
});

for (const offline of [false, true]) test("restart discards uncommitted replica and owner credentials with offline=" + offline, async t => {
  const f = await fixture(t);
  const bytes = f.source.encodeState();
  const original = join(f.directory, "original.splitpage");
  await writeFile(original, JSON.stringify(f.source.document()));
  const before = await readFile(original);
  const id = randomUUID();
  const created = await f.main.create("tab", id, contentHash(bytes), bytes, f.address);
  assert.equal(created.kind, "created");
  const name = created.deployment + "/" + created.scriptId;
  const copy = await f.replicaStore().open(name, STORE_OPTIONS);
  assert.equal(copy.kind, "opened");
  seedReplica(copy.session, { A: "Interrupted share" });
  assert.equal((await copy.flush()).kind, "stored");
  await copy.membership?.join({ token: created.owner, role: "owner", guestLinkToken: created.guest });
  copy.session.close();
  await copy.closed;
  const pending = await f.journal();
  assert.equal(pending.pending[0]?.replica, name);
  const text = JSON.stringify(pending);
  assert.equal(text.includes(created.owner) || text.includes(created.guest), false);

  f.offline(offline);
  const restart = f.start();
  await restart.recover();
  await restart.retryAbandons();
  assert.deepEqual(await readFile(original), before);
  const reopened = await f.replicaStore().open(name, STORE_OPTIONS);
  assert.equal(reopened.kind, "opened");
  try {
    assert.equal(reopened.restored, false);
    assert.equal(await reopened.membership?.record(), null);
  } finally { reopened.session.close(); await reopened.closed; }
  const waiting = await f.journal();
  assert.deepEqual(waiting.pending, []);
  assert.deepEqual(Object.values(waiting.abandon).flat(), offline ? [id] : []);
  if (offline) {
    assert.deepEqual(f.abandons, []);
    f.offline(false);
    await restart.retryAbandons();
  }
  assert.deepEqual(f.abandons, [{ id, status: 204 }]);
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
});

test("a restart during an upload abandons the id recorded before sending the request", async t => {
  const f = await fixture(t);
  const gate = f.pauseReply();
  const original = f.source.encodeState();
  const sharing = f.share();
  try {
    await gate.received;
    const pending = await f.journal();
    assert.equal(pending.pending[0]?.contentHash, contentHash(original));
    assert.equal(pending.pending[0]?.replica, undefined);
    const restart = f.start();
    await restart.recover();
    await restart.retryAbandons();
    assert.deepEqual(f.abandons, [{ id: f.creates[0]?.id, status: 204 }]);
    assert.deepEqual(f.source.encodeState(), original);
    f.loseReply(true);
  } finally { gate.release(); }
  assert.equal((await sharing).kind, "unreachable");
  assert.equal(f.entered(), 0);
  assert.deepEqual(await f.journal(), { pending: [], abandon: {} });
});

test("a snapshot over one relay transfer is refused before hashing or uploading", async t => {
  const source = seedRelaySession();
  t.after(source.close);
  const operations = createOperations({
    session: { epoch: () => 1, generation: () => 1 },
    document: { id: () => source.document().docId },
    destination: { identity: () => null, generation: () => 0 }
  });
  const never = () => { assert.fail("Over-limit snapshot reached the upload path"); };
  const workflow = createShareAttempt({
    operations, generation: () => 1, current: () => enterSharedDocument(source.document()), hold: () => () => {},
    snapshot: () => new Uint8Array(transfer.RELAY_MAX_PAYLOAD_BYTES + 1), hash: never, newId: never,
    relay: { create: never, abandon: never, complete: never }, enter: never, link: never
  });
  assert.deepEqual(await workflow.share("https://relay.example", new AbortController().signal, never), { kind: "too-large" });
});
