import assert from "node:assert/strict";
import { test } from "node:test";
import type { PresenceProfile } from "../../../../src/application/collaboration/presence.ts";
import { RelayBridge, RelaySignals } from "./relay-harness.ts";
import { ORIGIN, serverHarness } from "./server-harness.ts";

// why: an idle client renews its presence after 15 seconds, so a longer limit would hide a missed reconnect.
const BEFORE_RENEWAL_MS = 14_000;

test("the relay server shows idle people again after a half-open reconnect and a credential refresh", async t => {
  const kit = serverHarness(t, BEFORE_RENEWAL_MS);
  kit.seed();
  const run = kit.launch();
  const port = await run.port();
  const bridge = new RelayBridge(`ws://127.0.0.1:${port}`, new RelaySignals(t.signal), ORIGIN);
  t.after(() => bridge.close());
  const ada = kit.copy(Number(new URL(await bridge.listen()).port)), ben = kit.copy(port);
  const profile = { color: "#80BDFB", view: "split", beat: null, side: null, caret: null } satisfies Omit<PresenceProfile, "name">;
  ada.relay.publishPresence({ name: "Ada", ...profile });
  ben.relay.publishPresence({ name: "Ben", ...profile });
  const names = (copy: typeof ada) => copy.peers().map(peer => peer.name);
  async function together() {
    await kit.until(() => names(ada).length && names(ben).length ? true : undefined);
    assert.deepEqual([names(ada), names(ben)], [["Ben"], ["Ada"]]);
  }
  await together();

  const [first] = bridge.links;
  assert.ok(first);
  first.strand();
  await kit.until(() => names(ada).length === 0 || undefined);
  await together();
  first.cut();
  ada.relay.publishPresence({ name: "Ada", ...profile, view: "writer" });
  await kit.until(() => ben.peers()[0]?.view === "writer" || undefined);
  await together();

  ada.relay.reconnectWithToken(kit.invitation().token);
  await kit.until(() => names(ben).length === 0 || undefined);
  await together();
});
