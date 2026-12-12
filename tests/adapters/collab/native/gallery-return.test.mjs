import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { convertRelay } from "../../../../tools/convert-gallery.mjs";
import { seed } from "./restore-harness.ts";
import { serverHarness } from "./server-harness.ts";

test("a returning writer crosses conversion only with a covered copy and an offline deletion stays local", { timeout: 30000 }, async t => {
  const kit = serverHarness(t), run = kit.launch();
  await run.port();
  const original = seed();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), original);
  await run.stop("clean");
  await convertRelay(kit.directory, "apply");
  const port = await kit.launch().port();
  const local = new Y.Doc({ gc: false });
  t.after(() => local.destroy());
  Y.applyUpdate(local, original);
  local.getMap("meta").get("title").delete(0, 1);
  const pending = Y.encodeStateAsUpdate(local);
  const offline = kit.copy(port, { kind: "stored-script", state: pending }, scriptId, guest.token);
  const returning = kit.copy(port, { kind: "stored-script", state: original }, scriptId, owner.token);
  const fresh = kit.copy(port, { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => offline.events.some(event => event.kind === "merge-too-large") && returning.relay.status().firstSyncDone && fresh.relay.status().firstSyncDone || undefined);
  assert.deepEqual(offline.session.encodeState(), pending);
  assert.equal(offline.relay.status().connected, false);
  assert.equal(offline.session.document().title, "efore");
  for (const peer of [returning, fresh]) {
    assert.equal(peer.session.document().title, "Before");
    assert.equal(peer.session.ydoc.getMap("meta").get("format"), 2);
    assert.equal(peer.session.isStoredScript(), true);
  }
  assert.equal(returning.session.commands.setField({ kind: "beat", id: "A", field: "status" }, "ready").kind, "written");
  await kit.until(() => fresh.session.document().rows[0].status === "ready" || undefined);
});

test("an initially empty provider cannot upload a local picture to a converted relay on reconnect", { timeout: 30000 }, async t => {
  const kit = serverHarness(t), run = kit.launch(), port = await run.port();
  const { scriptId, owner, guest } = await run.createScriptWithCredentials(randomUUID(), seed());
  const writer = kit.copy(port, { kind: "empty" }, scriptId, owner.token);
  await kit.until(() => writer.relay.status().firstSyncDone || undefined);
  await run.stop("clean");
  await kit.until(() => !writer.relay.status().connected || undefined);
  const imageRef = { sha256: "1".repeat(64), width: 1, height: 1, mime: "image/png" };
  assert.equal(writer.session.commands.setField({ kind: "gallery", id: "A" }, { imageRef }).kind, "written");
  const saved = writer.session.encodeState();
  await convertRelay(kit.directory, "apply");
  const next = kit.launch({ SPLITPAGE_PORT: String(port) });
  assert.equal(await next.port(), port);
  await kit.until(() => writer.events.some(event => event.kind === "merge-too-large") || undefined);
  assert.deepEqual(writer.session.document().rows[0].imageRef, imageRef);
  assert.deepEqual(writer.session.encodeState(), saved);
  assert.equal(writer.session.ydoc.getMap("meta").get("format"), 1);
  const fresh = kit.copy(port, { kind: "empty" }, scriptId, guest.token);
  await kit.until(() => fresh.relay.status().firstSyncDone || undefined);
  assert.equal(fresh.session.ydoc.getMap("meta").get("format"), 2);
  assert.equal(fresh.session.document().rows[0].imageRef, null);
});
