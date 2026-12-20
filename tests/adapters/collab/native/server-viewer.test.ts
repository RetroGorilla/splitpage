import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { HocuspocusProvider, MessageType } from "@hocuspocus/provider";
import type { onMessageParameters } from "@hocuspocus/provider";
import { Doc } from "yjs";
import { backupRelay, restoreRelay, verifyCopy } from "../../../../collab-server/backup.ts";
import { mayAccessScript } from "../../../../collab-server/policy.ts";
import { DB_NAME, verifyDatabase } from "../../../../collab-server/storage.ts";
import { readInvitationSeed } from "../../../../src/adapters/collab/native/invitation-snapshot.ts";
import { eventResult } from "./indexeddb-fixture.ts";
import { appendText, contentHash, ORIGIN, removeAccountSchema, serverHarness, storedText } from "./server-harness.ts";

const ACTIONS = [
  "connect", "write", "history:read", "history:name", "history:restore", "pictures:read", "pictures:upload",
  "owner:manage", "operator:manage", "password:exchange", "unknown", "link:read"
];

test("script permissions cover every action for each role, credential kind, account binding and editor switch", () => {
  const expected = {
    owner:  [true, true, true, true,  true,  true, true,  true,  false, false, false, true],
    editor: [true, true, true, false, false, true, true,  false, false, false, false, true],
    viewer: [true, false,true, false, false, true, false, false, false, false, false, false]
  };
  for (const level of ["owner", "editor", "viewer"] as const) {
    for (const kind of ["invitation", "device", "link"] as const) {
      for (const accountBound of [false, true]) {
        for (const [i, action] of ACTIONS.entries()) {
          const principal = { level, kind, accountBound };
          const link = action === "password:exchange" && level === "editor" && kind === "link";
          assert.equal(mayAccessScript(principal, action), expected[level][i] || link, `${level} ${kind} ${action}`);
          for (const editorsCanName of [false, true]) {
            for (const editorsCanRestore of [false, true]) {
              const naming = editorsCanName && action === "history:name" && level === "editor";
              const restoring = editorsCanRestore && accountBound && action === "history:restore" && level === "editor";
              assert.equal(mayAccessScript(principal, action, { editorsCanName, editorsCanRestore }),
                expected[level][i] || link || naming || restoring,
                `${level} ${kind} ${action} account=${accountBound} naming=${editorsCanName} restore=${editorsCanRestore}`);
            }
          }
        }
      }
    }
  }
  for (const action of ACTIONS) {
    assert.equal(mayAccessScript("operator", action), action === "operator:manage" || action === "owner:manage", action);
  }
});

test("a viewer can read history and pictures but cannot change either or manage the script", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const state = kit.seed();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), state);
  assert.ok(owner && guest);
  const script = `scripts/${scriptId}`;
  const issued = await run.owner(script + "/invitations", {
    method: "POST", body: JSON.stringify({ role: "viewer", label: "Screening" })
  });
  assert.equal(issued.status, 201);
  const viewer = await issued.json() as { role: string; token: string };
  kit.redact(viewer.token);
  assert.equal(viewer.role, "viewer");
  const picture = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001", "hex"));
  const picturePath = `/pictures/${contentHash(picture)}`;
  const upload = { method: "PUT", body: picture, headers: { "Content-Type": "image/png", Origin: ORIGIN } };
  assert.equal((await run.owner(script + picturePath, upload, owner.token)).status, 201);
  const allowed = await run.owner(script + "/permissions", {
    method: "PUT", body: JSON.stringify({ editorsCanName: true })
  }, owner.token);
  assert.equal(allowed.status, 204);
  for (const [role, credential, statuses] of [
    ["owner", owner, [200, 404, 200, 404, 400, 200, 204, 204, 200, 200, 403]],
    ["editor", guest, [200, 404, 200, 404, 403, 200, 204, 204, 403, 403, 200]],
    ["viewer", viewer, [200, 404, 200, 403, 403, 200, 403, 204, 403, 403, 403]]
  ] as const) {
    const routes: [string, RequestInit][] = [
      ["/history/v1", {}], ["/history/v1/999", {}], ["/versions", {}],
      ["/history/v1/999/name", { method: "PUT", body: '"Named"' }],
      ["/history/v1/999/restore", { method: "POST", body: "invalid" }],
      [picturePath, {}], [picturePath, upload], ["/link", { method: "HEAD" }], ["/permissions", {}], ["/password", {}],
      ["/password-exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"password":null}' }]
    ];
    for (const [i, [path, init]] of routes.entries()) {
      const response = await run.owner(script + path, init, credential.token);
      assert.equal(response.status, statuses[i], `${role} ${init.method ?? "GET"} ${path}`);
      if (path === "/history/v1") {
        const { canName, canRestore } = await response.json() as { canName: boolean; canRestore: boolean };
        assert.equal(canName, role !== "viewer");
        assert.equal(canRestore, role === "owner");
      } else {
        await response.body?.cancel();
      }
    }
    assert.equal((await run.owner(script + "/invitations", {}, credential.token)).status, 401);
  }
  assert.equal((await run.owner(script + "/reset", { method: "POST" }, viewer.token)).status, 403);
  assert.equal((await run.owner(script, { method: "DELETE" }, viewer.token)).status, 403);
});

test("old clients can sync as owner or editor, and a viewer's live and reconnect writes never reach peers", { timeout: 25_000 }, async t => {
  const kit = serverHarness(t);
  const run = kit.launch();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), kit.seed());
  assert.ok(owner && guest);
  const response = await run.owner(`scripts/${scriptId}/invitations`, {
    method: "POST", body: JSON.stringify({ role: "viewer", label: "Screening" })
  });
  assert.equal(response.status, 201);
  const { token } = await response.json() as { token: string };
  kit.redact(token);
  const url = `ws://127.0.0.1:${await run.port()}`;
  const legacy = url + "?wire=1&schema=" + COLLABORATION_SCHEMA;
  const modern = legacy + "&roles=1";
  const refused = eventResult<string>();
  const pending = new HocuspocusProvider({
    url: legacy, name: scriptId, token, awareness: null,
    onAuthenticationFailed({ reason }) { refused.resolve(reason); }
  });
  t.after(() => { pending.destroy(); pending.document.destroy(); });
  assert.equal(await refused.promise, "unsupported-version");
  const peer = kit.copy(await run.port(), { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => peer.text() === "word" || undefined);
  for (const credential of [owner, guest]) {
    const ready = eventResult<string>();
    const oldApp = new HocuspocusProvider({
      url: legacy, name: scriptId, token: credential.token, awareness: null,
      onSynced() { ready.resolve(oldApp.authorizedScope ?? "missing"); }
    });
    t.after(() => { oldApp.destroy(); oldApp.document.destroy(); });
    assert.equal(await ready.promise, "read-write");
  }
  assert.equal((await readInvitationSeed(url, scriptId, token, t.signal)).readOnly, true);
  const draft = new Doc();
  t.after(() => draft.destroy());
  function connect() {
    const ready = eventResult<string>();
    const denied = eventResult<undefined>();
    const provider = new HocuspocusProvider({
      url: modern, name: scriptId, token, document: draft, awareness: null,
      onAuthenticated({ scope }) { ready.resolve(scope); }
    });
    provider.on("message", ({ message }: onMessageParameters) => {
      message.readVarString();
      if (message.readVarUint() === MessageType.SyncStatus && message.readVarUint() === 0) denied.resolve(undefined);
    });
    t.after(() => provider.destroy());
    return { provider, scope: ready.promise, denied: denied.promise };
  }
  const first = connect();
  assert.equal(await first.scope, "readonly");
  const probe = draft.getText("viewer-probe");
  probe.insert(0, "live");
  await first.denied;
  assert.equal(peer.session.ydoc.getText("viewer-probe").toString(), "");
  first.provider.destroy();
  probe.insert(4, " and offline");
  const returning = connect();
  assert.equal(await returning.scope, "readonly");
  await returning.denied;
  appendText(peer.session, " from owner", 4);
  const fresh = kit.copy(await run.port(), { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => fresh.text() === "word from owner" || undefined);
  assert.equal(peer.session.ydoc.getText("viewer-probe").toString(), "");
  assert.equal(fresh.session.ydoc.getText("viewer-probe").toString(), "");
});

test("a v10 relay upgrades its grants and a v18 backup and isolated restore keep the viewer grant", { timeout: 20_000 }, async t => {
  const kit = serverHarness(t);
  const first = kit.launch();
  const { scriptId, owner, guest } = await first.createScriptWithCredentials(randomUUID(), kit.seed());
  assert.ok(owner && guest);
  const script = `scripts/${scriptId}`;
  assert.equal((await first.owner(script + "/permissions", {
    method: "PUT", body: JSON.stringify({ editorsCanName: true })
  }, owner.token)).status, 204);
  await first.stop("clean");
  const path = join(kit.directory, DB_NAME);
  {
    using v10 = new DatabaseSync(path);
    removeAccountSchema(v10);
    v10.exec("ALTER TABLE scripts DROP COLUMN deleted_at; DROP TABLE update_journal; DROP TABLE update_quarantine; ALTER TABLE invitations DROP COLUMN access_level; PRAGMA user_version = 10");
    assert.equal(verifyDatabase(v10), 10);
  }
  const upgraded = kit.launch({}, new URL("./server-process.ts", import.meta.url));
  await upgraded.port();
  const levels = "SELECT role, access_level FROM invitations WHERE script = ? ORDER BY id";
  using live = new DatabaseSync(path, { readOnly: true });
  assert.equal(verifyDatabase(live), 18);
  assert.equal(live.prepare("SELECT access_level FROM invitations WHERE id = ?").get(owner.id)?.access_level, "owner");
  assert.equal(live.prepare("SELECT access_level FROM invitations WHERE id = ?").get(guest.id)?.access_level, "editor");
  const listing = await upgraded.owner(script + "/history/v1", {}, guest.token);
  assert.equal(listing.status, 200);
  assert.equal((await listing.json() as { canName: boolean }).canName, true);
  const issued = await upgraded.owner(script + "/invitations", {
    method: "POST", body: JSON.stringify({ role: "viewer", label: "Screening" })
  });
  assert.equal(issued.status, 201);
  const viewer = await issued.json() as { id: string; token: string };
  kit.redact(viewer.token);
  const archive = join(kit.directory, "backups", await backupRelay({ SPLITPAGE_DATA_DIR: kit.directory }));
  const target = join(kit.directory, "isolated");
  await restoreRelay(archive, target);
  assert.equal(storedText(target, scriptId), "word");
  using restored = new DatabaseSync(join(target, DB_NAME));
  assert.equal(verifyDatabase(restored), 18);
  assert.deepEqual(restored.prepare(levels).all(scriptId), live.prepare(levels).all(scriptId));
  assert.equal(restored.prepare("SELECT revoked FROM invitations WHERE id = ?").get(viewer.id)?.revoked, 1);
  using saved = new DatabaseSync(join(archive, DB_NAME), { readOnly: true });
  restored.prepare("UPDATE invitations SET revoked = 0").run();
  verifyCopy(saved, restored);
  restored.prepare("UPDATE invitations SET access_level = 'editor' WHERE id = ?").run(viewer.id);
  assert.throws(() => verifyCopy(saved, restored), /invitations differ/);
});
