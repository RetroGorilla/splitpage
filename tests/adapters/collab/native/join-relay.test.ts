import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { openWriter } from "../../../../collab-server/storage.ts";
import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { readInvitationSeed } from "../../../../src/adapters/collab/native/invitation-snapshot.ts";
import { prepareNativeHistoryRestore } from "../../../../src/adapters/collab/native/restore.ts";
import { parseSplitpageFile } from "../../../../src/adapters/formats/splitpage-file.ts";
import { migrateRows } from "../../../../src/bootstrap/document-ports.ts";
import { anchor, open, seed, written } from "./restore-harness.ts";
import { NAME, serverHarness, storedState } from "./server-harness.ts";

function setup(t: TestContext, format = 1) {
  const kit = serverHarness(t);
  const bytes = seed({ rows: [{ id: "A", audioText: "ab" }, { id: "B", audioText: "cd" }] });
  const original = open(format === 1 ? bytes : convertGalleryHead(bytes, []).state);
  written(original.commands.joinRow("B", "A", " / "));
  const marker = Y.encodeSnapshotV2(Y.snapshot(original.ydoc)), input = original.encodeState();
  original.close();
  const state = convertJoinHead(input, [marker]).state;
  using db = openWriter(kit.directory);
  db.prepare("INSERT INTO documents(name,state) VALUES (?,?)").run(NAME, state);
  return { kit, input, state, marker };
}

const unexpected = async () => { throw new Error("Unexpected recovery"); };
const timeout = 25_000;

for (const format of [1, 2]) test(`upgraded relay admits a fresh invitation and a covered format ${format} device`, { timeout }, async t => {
  const { kit, input, state, marker } = setup(t, format);
  const run = kit.launch(), port = await run.port();
  const token = kit.invitation().token, url = "ws://127.0.0.1:" + port;
  const invitation = await readInvitationSeed(url, NAME, token, t.signal);
  const a = kit.copy(port, { kind: "state", state: invitation.state }, NAME, token, unexpected);
  const b = kit.copy(port, { kind: "state", state: input }, NAME, token, unexpected);
  const c = kit.copy(port, { kind: "empty" }, NAME, token, unexpected);
  await kit.until(() => [a, b, c].every(copy => copy.relay.status().firstSyncDone) || undefined);
  const generation = a.session.ydoc.getMap("meta").get("joinGeneration");
  assert.equal(typeof generation, "string");
  for (const copy of [a, b, c]) {
    assert.equal(copy.text(), "ab / cd");
    assert.equal(copy.session.ydoc.getMap("meta").get("format"), 3);
    assert.equal(copy.session.ydoc.getMap("meta").get("joinGeneration"), generation);
    assert.equal(copy.session.commands.undo().kind, "unchanged");
  }
  written(b.session.commands.typeText(anchor(b.session, 1, 1, "B"), "X", {}));
  await kit.until(() => [a, b, c].every(copy => copy.text() === "ab X/ cd") || undefined);
  written(b.session.commands.undo());
  await kit.until(() => [a, b, c].every(copy => copy.text() === "ab / cd") || undefined);
  written(b.session.commands.redo());
  await kit.until(() => [a, b, c].every(copy => copy.text() === "ab X/ cd") && b.relay.status().serverSaved || undefined);
  const current = a.session.encodeState();
  const { update } = prepareNativeHistoryRestore(current, marker);
  assert.ok(update);
  const restored = open(current);
  try {
    Y.applyUpdate(restored.ydoc, update);
    assert.equal(restored.ydoc.getMap("meta").get("joinGeneration"), generation);
    assert.equal(restored.document().rows[0]?.audioText, "ab / cd");
  } finally { restored.close(); }
  a.close();
  b.close();
  c.close();
  await run.stop("clean");
  const relaunched = kit.launch(), next = await relaunched.port();
  const back = kit.copy(next, { kind: "state", state }, NAME, token, unexpected);
  await kit.until(() => back.relay.status().firstSyncDone && back.text() === "ab X/ cd" || undefined);
  assert.equal(back.session.ydoc.getMap("meta").get("joinGeneration"), generation);
});

for (const action of ["type", "delete", "cancel", "error", "edit during save"]) test(`unverified device stays off the upgraded relay on ${action}`, { timeout }, async t => {
  const { kit, input, state } = setup(t);
  const local = open(input, 1488);
  if (action === "delete") written(local.commands.deleteText(anchor(local, 0, 1)));
  else written(local.commands.typeText(anchor(local, 0), "X", {}));
  const device = local.encodeState(), expected = local.document().rows[0]?.audioText;
  local.close();
  const run = kit.launch(), port = await run.port(), files: string[] = [];
  const writer = kit.copy(port, { kind: "state", state: device }, NAME, kit.invitation().token, async file => {
    files.push(file);
    if (action === "edit during save") written(writer.session.commands.typeText(anchor(writer.session, 0), "Y", {}));
    if (action === "error") throw new Error("Storage unavailable");
    return action !== "cancel";
  });
  const refusal = await kit.until(() => writer.events.find(event => event.kind === "join-recovery"));
  assert.match(refusal.message, action === "error" || action === "cancel" || action === "edit during save" ? /Export a copy/ : /separate recovery copy/);
  assert.equal(files.length, 1);
  const file = files[0];
  assert.ok(file);
  const recovered = migrateRows(parseSplitpageFile(file));
  assert.equal(recovered.rows[0]?.audioText, expected);
  assert.notEqual(recovered.docId, writer.session.document().docId);
  assert.equal(writer.relay.status().firstSyncDone, false);
  assert.equal(writer.relay.status().serverSaved, false);
  if (action === "edit during save") assert.equal(writer.text(), "YXab / cd");
  else assert.deepEqual(writer.session.encodeState(), device);
  const fresh = kit.copy(port, { kind: "state", state }, NAME, kit.invitation().token, unexpected);
  await kit.until(() => fresh.relay.status().firstSyncDone || undefined);
  assert.equal(fresh.text(), "ab / cd");
  assert.deepEqual(fresh.session.encodeState(), state);
  assert.deepEqual(Uint8Array.from(storedState(kit.directory)), state);
});

for (const reason of ["relay-unreachable", "password-changed", "access-removed", "closed", "edit before retry"]) {
  test(`a device stays private on ${reason} while checking the upgrade`, { timeout }, async t => {
    const { kit, input, state } = setup(t);
    const port = await kit.launch().port();
    let reads = 0;
    const files: string[] = [];
    globalThis.WebSocket = class extends globalThis.WebSocket {
      constructor(url: string | URL) {
        super(url);
        if (new URL(url).searchParams.get("gallery") !== "read" || ++reads > 2) return;
        this.addEventListener("open", () => this.close(4000, reason), { once: true });
      }
    };
    const device = kit.copy(port, { kind: "state", state: input }, NAME, kit.invitation().token, async file => {
      files.push(file);
      return true;
    });
    const event = await kit.until(() => device.events.find(e =>
      e.kind === "temporary-refusal" || e.kind === "authentication-failed" || e.kind === "join-recovery"));
    assert.deepEqual(device.session.encodeState(), input);
    assert.equal(device.relay.status().firstSyncDone, false);
    if (reason === "closed" || reason === "relay-unreachable" || reason === "edit before retry") {
      assert.deepEqual(event, { kind: "temporary-refusal", reason: "relay-unreachable" });
      if (reason === "closed") {
        device.close();
        await new Promise(resolve => setTimeout(resolve, 750));
        assert.equal(reads, 2);
      } else if (reason === "edit before retry") {
        written(device.session.commands.typeText(anchor(device.session, 0), "X", {}));
        await kit.until(() => device.events.find(e => e.kind === "join-recovery"));
        assert.equal(reads, 3);
        assert.equal(device.relay.status().firstSyncDone, false);
        assert.equal(device.text(), "Xab / cd");
        const file = files[0];
        assert.ok(file);
        assert.equal(migrateRows(parseSplitpageFile(file)).rows[0]?.audioText, "Xab / cd");
      } else {
        await kit.until(() => device.relay.status().firstSyncDone || undefined);
        assert.equal(reads, 3);
        assert.equal(device.text(), "ab / cd");
        assert.equal(device.session.ydoc.getMap("meta").get("format"), 3);
      }
    } else {
      assert.deepEqual(event, { kind: "authentication-failed", reason });
      assert.equal(reads, 1);
    }
    assert.equal(files.length, reason === "edit before retry" ? 1 : 0);
    assert.deepEqual(Uint8Array.from(storedState(kit.directory)), state);
  });
}

test("a different conversion of the same script and older readers never sync", { timeout }, async t => {
  const { kit, input, state } = setup(t);
  const port = await kit.launch().port(), token = kit.invitation().token;
  const other = convertJoinHead(input).state;
  const attempted = kit.copy(port, { kind: "state", state: other }, NAME, token, unexpected);
  const refusal = await kit.until(() => attempted.events.find(event => event.kind === "authentication-failed"));
  assert.equal(refusal.reason, "unsupported-version");
  assert.equal(attempted.relay.status().firstSyncDone, false);
  assert.deepEqual(attempted.session.encodeState(), other);
  for (const query of ["schema=2&gallery=read", "schema=2&gallery=1", "schema=" + COLLABORATION_SCHEMA + "&gallery=3",
    "schema=" + COLLABORATION_SCHEMA + "&gallery=read&joins=a",
    "schema=" + COLLABORATION_SCHEMA + "&gallery=3&joins=a&joins=b"]) {
    const events = new EventTarget();
    const client = new HocuspocusProvider({
      url: "ws://127.0.0.1:" + port + "?wire=1&" + query, name: NAME, token, awareness: null,
      onAuthenticationFailed({ reason }) { events.dispatchEvent(new CustomEvent("refused", { detail: reason })); }
    });
    try {
      const [failed] = await once(events, "refused", { signal: t.signal });
      assert.equal(failed.detail, "unsupported-version");
      assert.equal(client.synced, false);
      assert.equal(Y.encodeStateAsUpdate(client.document).length, 2);
    } finally { client.destroy(); client.document.destroy(); }
  }
  assert.deepEqual(Uint8Array.from(storedState(kit.directory)), state);
});

test("a format 3 device refuses an unconverted relay without sending its local changes", { timeout }, async t => {
  const { kit, input, state } = setup(t);
  {
    using db = openWriter(kit.directory);
    db.prepare("UPDATE documents SET state=? WHERE name=?").run(input, NAME);
  }
  const local = open(state);
  written(local.commands.typeText(anchor(local, 0), "X", {}));
  const device = local.encodeState();
  local.close();
  const port = await kit.launch().port();
  const attempted = kit.copy(port, { kind: "state", state: device }, NAME, kit.invitation().token, unexpected);
  const refusal = await kit.until(() => attempted.events.find(event => event.kind === "authentication-failed"));
  assert.equal(refusal.reason, "unsupported-version");
  assert.equal(attempted.relay.status().firstSyncDone, false);
  assert.deepEqual(attempted.session.encodeState(), device);
  assert.deepEqual(Uint8Array.from(storedState(kit.directory)), input);
});

test("a client without a recovery destination refuses the upgraded relay before sync", { timeout }, async t => {
  const { kit, input, state } = setup(t);
  const port = await kit.launch().port();
  const attempted = kit.copy(port, { kind: "state", state: input }, NAME, kit.invitation().token);
  const refusal = await kit.until(() => attempted.events.find(event => event.kind === "authentication-failed"));
  assert.equal(refusal.reason, "unsupported-version");
  assert.equal(attempted.relay.status().firstSyncDone, false);
  assert.deepEqual(attempted.session.encodeState(), input);
  assert.deepEqual(Uint8Array.from(storedState(kit.directory)), state);
});
