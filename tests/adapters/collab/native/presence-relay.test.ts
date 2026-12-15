import assert from "node:assert/strict";
import { test } from "node:test";
import { openNativeRelay } from "../../../../src/adapters/collab/native/relay.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { PresencePeer } from "../../../../src/application/collaboration/presence.ts";
import { openRelayFixture, seedRelaySession } from "./relay-harness.ts";

test("idle peers see each other again after a dropped socket and a credential refresh", { timeout: 10000 }, async t => {
  const fixture = await openRelayFixture(t);
  const { signals } = fixture;
  const bridge = fixture.bridge();
  const address = await bridge.listen();
  const seed = seedRelaySession();
  const state = seed.encodeState();
  seed.close();
  function join(actor: string, url: string) {
    const sessionOptions = { actor, sanitize: (value: unknown) => String(value ?? "") };
    const session = openNativeSession({ kind: "stored-script", state }, sessionOptions);
    let peers: readonly PresencePeer[] = [];
    const relay = openNativeRelay(session, {
      url, name: "relay-script", token: "test-token", sessionOptions,
      onEvent: () => signals.notify(),
      onPresence(next) { peers = next; signals.notify(); }
    });
    t.after(relay.close);
    relay.publishPresence({ name: actor, color: "#80BDFB", view: "split", beat: null, side: null, caret: null });
    return { relay, names: () => peers.map(peer => peer.name) };
  }
  const ada = join("Ada", address), ben = join("Ben", fixture.url);
  async function together() {
    await signals.until(() => ada.names().length && ben.names().length ? true : undefined);
    assert.deepEqual(ben.names(), ["Ada"]);
    assert.deepEqual(ada.names(), ["Ben"]);
  }
  await together();
  const first = bridge.links[0];
  assert.ok(first);
  first.cut();
  await signals.until(() => !ben.names().length && !ada.names().length ? true : undefined);
  await together();
  ada.relay.reconnectWithToken("test-token");
  await signals.until(() => ben.names().length === 0 ? true : undefined);
  await together();
});
