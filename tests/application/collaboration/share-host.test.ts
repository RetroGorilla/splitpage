import assert from "node:assert/strict";
import { test } from "node:test";
import { createShareCapability, shareHostIdentity } from "../../../src/application/collaboration/share-host.ts";
import type { ShareHost, ShareHostScope } from "../../../src/application/collaboration/share-host.ts";

const SCOPE = { address: "https://relay.example", deployment: "deployment" };
const HOST: ShareHost = { origin: "https://relay.example", deployment: "deployment", accountId: "account", deviceId: "device" };

function harness() {
  let desktop = false;
  let scope: ShareHostScope | null = SCOPE;
  const checks: { scope: ShareHostScope; resolve: (host: ShareHost | null) => void; reject: (error: Error) => void }[] = [];
  let changes = 0;
  const capability = createShareCapability({
    desktop: () => desktop,
    scope: () => scope,
    check: requested => new Promise((resolve, reject) => { checks.push({ scope: requested, resolve, reject }); }),
    changed: () => { changes++; }
  });
  return {
    capability, checks,
    changes: () => changes,
    setDesktop(value: boolean) { desktop = value; },
    setScope(value: ShareHostScope | null) { scope = value; }
  };
}

test("browser sharing is offered only after the relay confirms a hosting grant for the remembered scope", async () => {
  const h = harness();
  assert.equal(h.capability.available(), false);
  const refreshed = h.capability.refresh();
  assert.deepEqual(h.checks.map(check => check.scope), [SCOPE]);
  assert.equal(h.capability.available(), false, "a pending check offers nothing");
  h.checks[0]?.resolve(HOST);
  await refreshed;
  assert.equal(h.capability.available(), true);
  assert.deepEqual(h.capability.host(), HOST);
  assert.equal(h.changes(), 1);

  const unchanged = h.capability.refresh();
  h.checks[1]?.resolve({ ...HOST });
  await unchanged;
  assert.equal(h.changes(), 1, "an identical host is no change");

  const denied = h.capability.refresh();
  h.checks[2]?.resolve(null);
  await denied;
  assert.equal(h.capability.available(), false);
  assert.equal(h.changes(), 2);

  const failing = h.capability.refresh();
  h.checks[3]?.reject(new Error("offline"));
  await failing;
  assert.equal(h.capability.available(), false, "a failed check never offers sharing");
});

test("a later account or relay change wins over an earlier check that answers late", async () => {
  const h = harness();
  const first = h.capability.refresh();
  h.setScope(null);
  const signedOut = h.capability.refresh();
  assert.equal(h.checks.length, 1, "no scope means no relay check");
  await signedOut;
  h.checks[0]?.resolve(HOST);
  await first;
  assert.equal(h.capability.available(), false);
  assert.equal(h.capability.host(), null);
  assert.equal(h.changes(), 0);

  h.setScope(SCOPE);
  const switching = h.capability.refresh();
  const switched = h.capability.refresh();
  const other = { ...HOST, accountId: "other" };
  h.checks[2]?.resolve(other);
  await switched;
  h.checks[1]?.resolve(HOST);
  await switching;
  assert.deepEqual(h.capability.host(), other);
});

test("the desktop operator path keeps its own capability and never checks a browser account", async () => {
  const h = harness();
  h.setDesktop(true);
  await h.capability.refresh();
  assert.equal(h.checks.length, 0);
  assert.equal(h.capability.available(), true);
  assert.equal(h.capability.host(), null);
  assert.equal(shareHostIdentity(null), "desktop");
  assert.notEqual(shareHostIdentity(HOST), shareHostIdentity({ ...HOST, deviceId: "other" }));
});
