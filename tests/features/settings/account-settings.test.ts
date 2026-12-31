import assert from "node:assert/strict";
import { test } from "node:test";
import { createAccountSettings } from "../../../src/features/settings/account-settings.ts";
import type { AccountDownloads, RelayAccountSettingsPort } from "../../../src/features/settings/ports.ts";
import type { RelayAccountDevice, RelayAccountOperation, RelayAccountReply } from "../../../shared/relay-account-contract.d.ts";

const unused: Pick<RelayAccountSettingsPort, "copy" | "confirm" | "downloads"> = {
  copy: async () => assert.fail("copied"), confirm: () => assert.fail("asked"), downloads: async () => assert.fail("looked for downloads")
};

async function signedIn(port: Partial<RelayAccountSettingsPort>, replies: Partial<Record<RelayAccountOperation[0], () => RelayAccountReply>> = {}) {
  const asked: RelayAccountOperation[] = [];
  let devices: RelayAccountDevice[] = [{ deviceId: "here", label: "Desk", revokedAt: null }, { deviceId: "old", label: "Old <laptop>", revokedAt: null },
    { deviceId: "gone", label: "Sold phone", revokedAt: 5 }];
  const account = createAccountSettings({
    ...unused,
    remembered: () => ({ address: "https://relay.test/", deployment: "deploy" }),
    remember() {},
    takeInitialLink: () => null,
    deviceLabel: "Test",
    async invoke(_address, _deployment, operation) {
      asked.push(operation);
      const reply = replies[operation[0]];
      if (reply) return reply();
      if (operation[0] === "status") return { kind: "signed-in", accountId: "account", deviceId: "here", displayName: "Riley" };
      if (operation[0] === "list-devices") return { kind: "devices", devices };
      if (operation[0] === "sign-out") return { kind: "signed-out" };
      assert.equal(operation[0], "remove-device");
      devices = devices.filter(device => device.deviceId !== operation[1]);
      return { kind: "device-removed" };
    },
    ...port
  }, () => {});
  account.opened();
  await new Promise(resolve => { setImmediate(resolve); });
  asked.length = 0;
  const status = () => account.body().match(/role="status">([^<]*)</)?.[1] ?? "";
  return { account, asked, status, remove: (device: string) => account.run("remove-device", { address: "", code: "", label: "", device }) };
}

test("adding a device gives one link that can be copied, and closing Settings forgets it", async () => {
  const code = "ae_" + "k".repeat(43), copied: string[] = [];
  let works = true;
  const { account, status } = await signedIn({ copy: async text => { copied.push(text); return works; } },
    { "add-device": () => ({ kind: "enrolment", code, expiresAt: 100 }) });
  await account.run("copy-link");
  assert.deepEqual(copied, []);
  await account.run("add-device");
  const link = "https://relay.test/?enrol#" + code;
  assert.ok(account.body().includes('value="' + link + '"'));
  await account.run("copy-link");
  assert.deepEqual([copied, status()], [[link], "Link copied."]);
  works = false;
  await account.run("copy-link");
  assert.match(status(), /Could not copy the link/);
  assert.ok(account.body().includes(link), "the link stays to be copied by hand");
  account.closed();
  assert.equal(account.body().includes(code), false);
});

test("another device is removed only after a yes, and this device and removed ones offer no button", async () => {
  let answer = false;
  const questions: string[] = [];
  const { account, asked, status, remove } = await signedIn({ confirm: text => { questions.push(text); return answer; } });
  const offered = () => Array.from(account.body().matchAll(/data-device="([^"]*)"/g), match => match[1]);
  assert.deepEqual(offered(), ["old"]);
  assert.doesNotMatch(account.body(), /Sold phone|<laptop>/);
  await remove("old");
  assert.deepEqual(asked, []);
  assert.match(questions[0] ?? "", /already saved on it stay there/);
  answer = true;
  await remove("old");
  assert.deepEqual(asked, [["remove-device", "old"], ["status"], ["list-devices"]]);
  assert.deepEqual([offered(), status()], [[], "Removed “Old &lt;laptop&gt;”."]);
});

for (const [reason, said, stays] of [["unreachable", /Could not reach the relay/, true], ["refused", /Could not remove/, true],
  ["revoked", /credential was refused or revoked/, false]] as const) {
  test("a device that could not be removed is not reported as removed: " + reason, async () => {
    const { account, status, remove } = await signedIn({ confirm: () => true }, { "remove-device": () => ({ kind: "failed", reason }) });
    await remove("old");
    assert.match(status(), said);
    assert.equal(account.body().includes("Old &lt;laptop&gt;"), stays);
  });
}

test("signing out leaves the scripts alone unless the switch is on, and the switch starts off", async () => {
  const { account, asked, status } = await signedIn({});
  assert.match(account.body(), /id="settings-account-remove-scripts">/);
  await account.run("sign-out");
  assert.deepEqual([asked, status()], [[["sign-out"]], ""]);
});

test("signing out with the switch on removes the scripts first and asks about unsent changes", async () => {
  let downloads: AccountDownloads = { kind: "open", title: "Pilot" }, answer = false, removed = 0, kept: string[] = [];
  const questions: string[] = [];
  const { account, asked, status } = await signedIn({
    downloads: async scope => { assert.equal(scope.deployment, "deploy"); return downloads; },
    confirm: text => { questions.push(text); return answer; }
  });
  account.removeScripts(true);
  assert.match(account.body(), /id="settings-account-remove-scripts" checked>/);
  await account.run("sign-out");
  assert.match(status(), /“Pilot” is open on this device/);
  downloads = { kind: "unknown" };
  await account.run("sign-out");
  assert.match(status(), /nothing was removed and you are still signed in/);
  const remove = async () => { removed++; return kept; };
  downloads = { kind: "ready", unsent: ["Pilot", ""], remove };
  await account.run("sign-out");
  assert.equal(removed, 0);
  assert.match(questions[0] ?? "", /“Pilot”, “Untitled Script” may be only on this device/);
  answer = true;
  kept = ["Pilot"];
  await account.run("sign-out");
  assert.match(status(), /Could not remove “Pilot”.*still signed in/);
  assert.deepEqual(asked, [], "a sign-out that removed too little does not go through");
  kept = [];
  downloads = { kind: "ready", unsent: [], remove };
  await account.run("sign-out");
  assert.deepEqual([asked, questions.length, status()], [[["sign-out"]], 2, "Your account’s scripts were removed from this device."]);
});

for (const reason of ["revoked", "unreachable"] as const) {
  test(`Settings distinguishes a ${reason === "revoked" ? "revoked device" : "temporary relay failure"}`, async () => {
    const account = createAccountSettings({
      ...unused,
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
