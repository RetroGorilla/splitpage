import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { openWriter } from "../../../../collab-server/storage.ts";
import { COLLABORATION_SCHEMA } from "../../../../shared/collaboration-schema.ts";
import { convertJoinHead } from "../../../../src/adapters/collab/native/convert-joins.ts";
import { convertGalleryHead } from "../../../../src/adapters/collab/native/convert-gallery.ts";
import { anchor, relaySeed, seed, written } from "./restore-harness.ts";
import { NAME, serverHarness, storedState } from "./server-harness.ts";

const timeout = 25_000;
const current = "schema=" + COLLABORATION_SCHEMA;

async function relayHolding(t: TestContext, state: Uint8Array) {
  const kit = serverHarness(t);
  {
    using db = openWriter(kit.directory);
    db.prepare("INSERT INTO documents(name,state) VALUES (?,?)").run(NAME, state);
  }
  const port = await kit.launch().port(), token = kit.invitation().token;
  return {
    kit, port, token,
    stored: () => Uint8Array.from(storedState(kit.directory)),
    async join(query: string) {
      const outcome = Promise.withResolvers<string>();
      const client = new HocuspocusProvider({
        url: "ws://127.0.0.1:" + String(port) + "?wire=1&" + query, name: NAME, token, awareness: null,
        onSynced() { outcome.resolve("synced"); },
        onAuthenticationFailed({ reason }) { outcome.resolve(reason); }
      });
      try {
        const result = await outcome.promise;
        const received = Y.encodeStateAsUpdate(client.document);
        if (result === "synced") assert.ok(received.length > 2);
        else assert.equal(received.length, 2, "a refused client receives nothing");
        return result;
      } finally { client.destroy(); client.document.destroy(); }
    }
  };
}

test("a relay holding a Format 3 script admits only its own readers and the matching conversion", { timeout }, async t => {
  const state = convertJoinHead(seed()).state;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const joins = String(doc.getMap("meta").get("joinGeneration"));
  doc.destroy();
  const relay = await relayHolding(t, state);
  for (const [query, expected] of [
    [`${current}&gallery=3&joins=${joins}`, "synced"], [`${current}&gallery=read`, "synced"],
    [`${current}&gallery=1`, "join-upgrade"], [`${current}&gallery=2`, "join-upgrade"], [`${current}&gallery=empty`, "join-upgrade"],
    [`${current}&gallery=3`, "unsupported-version"], [`${current}&gallery=3&joins=other`, "unsupported-version"],
    [`${current}&gallery=3&joins=${randomUUID()}`, "unsupported-version"],
    [`${current}&gallery=3&joins=${joins}&joins=${joins}`, "unsupported-version"],
    [`${current}&gallery=read&joins=${joins}`, "unsupported-version"],
    [`${current}&gallery=4&generation=${joins}`, "unsupported-version"],
    ["schema=2&gallery=read", "unsupported-version"], ["schema=2&gallery=1", "unsupported-version"]
  ] as const) assert.equal(await relay.join(query), expected, query);
  assert.deepEqual(relay.stored(), state);
});

test("a relay holding a Format 1 or 2 script names the gallery upgrade and refuses later formats", { timeout }, async t => {
  const original = seed(), converted = convertGalleryHead(original, []).state;
  for (const [state, cases] of [
    [original, [["1", "synced"], ["empty", "synced"], ["read", "synced"], ["2", "unsupported-version"], ["3&joins=a", "unsupported-version"]]],
    [converted, [["2", "synced"], ["read", "synced"], ["1", "gallery-upgrade"], ["empty", "gallery-upgrade"], ["3&joins=a", "unsupported-version"]]]
  ] as const) {
    const relay = await relayHolding(t, state);
    for (const [gallery, expected] of cases) assert.equal(await relay.join(`${current}&gallery=${gallery}`), expected, gallery);
    assert.deepEqual(relay.stored(), state);
  }
});

for (const format of [1, 2, 3]) test(`a Format 4 device refuses a relay holding Format ${String(format)} without sending its local changes`, { timeout }, async t => {
  const original = seed();
  const state = format === 1 ? original : format === 2 ? convertGalleryHead(original, []).state : convertJoinHead(original).state;
  const { kit, port, token, stored } = await relayHolding(t, state);
  const device = kit.copy(port, { kind: "state", state: relaySeed() }, NAME, token);
  written(device.session.commands.typeText(anchor(device.session, 5), " edited", {}));
  const local = device.session.encodeState();
  const refusal = await kit.until(() => device.events.find(event => event.kind === "authentication-failed"));
  assert.equal(refusal.reason, "unsupported-version");
  assert.equal(device.relay.status().firstSyncDone, false);
  assert.deepEqual(device.session.encodeState(), local);
  assert.deepEqual(stored(), state);
});
