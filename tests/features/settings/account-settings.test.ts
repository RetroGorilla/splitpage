import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountSettings } from "../../../src/features/settings/account-settings.ts";

for (const reason of ["revoked", "unreachable"] as const) {
  test(`Settings distinguishes a ${reason === "revoked" ? "revoked device" : "temporary relay failure"}`, async () => {
    const account = createAccountSettings({
      remembered: () => ({ address: "https://relay.test", deployment: "deploy" }),
      remember() {},
      takeInitialLink: () => null,
      deviceLabel: "Test",
      async invoke(_address, _deployment, [operation]) {
        if (operation === "status") return { kind: "signed-in", accountId: "account", deviceId: "device", displayName: "Riley" };
        assert.equal(operation, "list-devices");
        return { kind: "failed", reason };
      }
    }, () => {});
    await account.run("refresh");
    const html = account.body();
    if (reason === "revoked") {
      assert.doesNotMatch(html, /Signed in as Riley/);
      assert.match(html, /credential was refused or revoked/);
    } else {
      assert.match(html, /Signed in as Riley/);
      assert.match(html, /Could not reach the relay/);
    }
  });
}
