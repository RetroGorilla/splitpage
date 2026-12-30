import assert from "node:assert/strict";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { openFormat4Relay } from "../../../../src/adapters/collab/format4/relay.ts";
import { openNativeSession } from "../../../../src/adapters/collab/native/session.ts";
import type { PresencePeer, PresenceProfile } from "../../../../src/application/collaboration/presence.ts";
import { openRelayFixture, seedRelaySession } from "./relay-harness.ts";

async function presenceRoom(t: TestContext) {
  let disconnects = 0;
  const fixture = await openRelayFixture(t, {
    async onDisconnect() { disconnects++; signals.notify(); }
  });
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
    const seen: string[][] = [];
    const relay = openFormat4Relay(session, {
      url, name: "relay-script", token: "test-token", sessionOptions,
      onEvent: () => signals.notify(),
      onPresence(next) {
        peers = next;
        seen.push(next.map(peer => peer.name));
        signals.notify();
      }
    });
    t.after(relay.close);
    const profile = { name: actor, color: "#80BDFB", view: "split", beat: null, side: null, caret: null } satisfies PresenceProfile;
    relay.publishPresence(profile);
    return { relay, profile, seen, names: () => peers.map(peer => peer.name), views: () => peers.map(peer => peer.view) };
  }

  type Person = ReturnType<typeof join>;
  async function together(ada: Person, ben: Person) {
    await signals.until(() => ada.names().length && ben.names().length ? true : undefined);
    assert.deepEqual(ben.names(), ["Ada"]);
    assert.deepEqual(ada.names(), ["Ben"]);
  }
  function link(index: number) {
    const found = bridge.links[index];
    assert.ok(found);
    return found;
  }
  return { signals, address, url: fixture.url, join, together, link, disconnects: () => disconnects };
}

test("idle peers see each other again after a dropped socket and a credential refresh", { timeout: 10000 }, async t => {
  const { signals, address, url, join, together, link } = await presenceRoom(t);
  const ada = join("Ada", address), ben = join("Ben", url);
  await together(ada, ben);
  link(0).cut();
  await signals.until(() => !ben.names().length && !ada.names().length ? true : undefined);
  await together(ada, ben);
  for (let refresh = 0; refresh < 2; refresh++) {
    ada.relay.reconnectWithToken("test-token");
    await signals.until(() => ben.names().length === 0 ? true : undefined);
    await together(ada, ben);
  }
  assert.ok([...ada.seen, ...ben.seen].every(names => names.length <= 1));
});

test("idle peers see each other again when both sockets drop together", { timeout: 10000 }, async t => {
  const { signals, address, join, together, link } = await presenceRoom(t);
  const ada = join("Ada", address), ben = join("Ben", address);
  await together(ada, ben);
  link(0).cut();
  link(1).cut();
  await signals.until(() => !ben.names().length && !ada.names().length ? true : undefined);
  await together(ada, ben);
  assert.ok([...ada.seen, ...ben.seen].every(names => names.length <= 1));
});

test("a peer that reconnects before the relay notices its old socket died sees who is here, once", { timeout: 10000 }, async t => {
  const { signals, address, url, join, together, link, disconnects } = await presenceRoom(t);
  const ada = join("Ada", address), ben = join("Ben", url);
  await together(ada, ben);
  const arrivals = ben.seen.length;
  link(0).strand();
  await signals.until(() => ada.names().length === 0 ? true : undefined);
  await together(ada, ben);
  assert.equal(disconnects(), 0);

  link(0).cut();
  await signals.until(() => disconnects() ? true : undefined);
  ada.relay.publishPresence({ ...ada.profile, view: "writer" });
  await signals.until(() => ben.views()[0] === "writer" ? true : undefined);
  await together(ada, ben);
  assert.ok(ben.seen.slice(arrivals).every(names => names.length === 1));
  assert.ok(ada.seen.every(names => names.length <= 1));
});

test("a peer that left while this one was offline is not shown after reconnecting", { timeout: 10000 }, async t => {
  const { signals, address, url, join, together, link } = await presenceRoom(t);
  const ada = join("Ada", address), ben = join("Ben", url);
  await together(ada, ben);
  const cleo = join("Cleo", url);
  await signals.until(() => ada.names().length === 2 && ben.names().length === 2 && cleo.names().length === 2 ? true : undefined);
  link(0).cut();
  await signals.until(() => ada.names().length === 0 ? true : undefined);
  const offline = ada.seen.length;
  ben.relay.close();
  await signals.until(() => cleo.names().every(name => name !== "Ben") ? true : undefined);
  await signals.until(() => ada.names().length && cleo.names().length ? true : undefined);
  assert.deepEqual(ada.names(), ["Cleo"]);
  assert.deepEqual(cleo.names(), ["Ada"]);
  assert.ok(ada.seen.slice(offline).every(names => !names.includes("Ben")));
});
