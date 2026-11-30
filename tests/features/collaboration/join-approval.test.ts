import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mountJoinDialog } from "../../../src/features/collaboration/join.ts";
import type { JoinDialogPorts } from "../../../src/features/collaboration/ports.ts";
import { viewHarness } from "../view-harness.ts";

test("the Join dialog lets a browser invitation retry a temporarily unreachable relay", async t => {
  const { window, document } = viewHarness();
  const previous = { window: globalThis.window, document: globalThis.document };
  Object.assign(globalThis, { window, document });
  let attempts = 0;
  const dialog = mountJoinDialog({
    identity: { myColor: () => "", setCommentAuthor: () => {}, setMyColor: () => {} },
    editor: () => "Reader",
    async check() {
      if (++attempts === 1) return { kind: "failed", reason: "relay-unreachable" };
      return { kind: "ready", title: "Script", beats: 1, pictures: 0, async join() { return null; } };
    },
    settled() {}
  }, { kind: "browser", invitation: { script: "test", token: "link" } });
  t.after(() => {
    dialog.dispose();
    Object.assign(globalThis, previous);
    window.close();
  });
  await tick();
  const submit = document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");
  assert.ok(submit);
  assert.equal(submit.hidden, false);
  assert.equal(submit.textContent, "Try again");
  submit.click();
  await tick();
  assert.equal(attempts, 2);
  assert.equal(submit.textContent, "Join script");
  assert.equal(document.querySelector("#join-script-summary h3")?.textContent, "Script");
});

for (const approved of [true, false]) {
  test(approved ? "Join keeps the script hidden until approval" : "Join reports a decline without showing the script", async t => {
    const { window, document } = viewHarness();
    const previous = { window: globalThis.window, document: globalThis.document };
    Object.assign(globalThis, { window, document });
    type JoinCheck = Awaited<ReturnType<JoinDialogPorts["check"]>>;
    let respond: (value: JoinCheck) => void = () => {};
    const result = new Promise<JoinCheck>(resolve => { respond = resolve; });
    let joined = false;
    const dialog = mountJoinDialog({
      identity: { myColor: () => "", setCommentAuthor: () => {}, setMyColor: () => {} },
      editor: () => "Anonymous",
      async check(_invite, _signal, _password, approval) {
        if (!approval) return { kind: "failed", reason: "awaiting-approval" };
        assert.equal(approval.displayName, "Reader");
        assert.match(approval.token, /^[A-Za-z0-9_-]{43}$/);
        approval.waiting();
        return result;
      },
      settled() {}
    }, { kind: "browser", invitation: { script: "test", token: "link" } });
    t.after(() => {
      dialog.dispose();
      Object.assign(globalThis, previous);
      window.close();
    });
    await tick();
    const name = document.querySelector<HTMLInputElement>("#join-script-name");
    const summary = document.querySelector<HTMLElement>("#join-script-summary");
    const status = document.querySelector<HTMLElement>("#join-script-status");
    const submit = document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");
    assert.ok(name && summary && status && submit);
    assert.equal(submit.textContent, "Request to join");
    name.value = "Reader";
    submit.click();
    assert.equal(summary.hidden, true);
    assert.equal(summary.querySelector("h3")?.textContent, "");
    assert.equal(submit.hidden, true);
    assert.match(status.textContent ?? "", /Waiting for the owner/);
    respond(approved ? {
      kind: "ready", title: "Private title", beats: 2, pictures: 1, async join() { joined = true; return null; }
    } : { kind: "failed", reason: "declined" });
    await tick();
    if (approved) {
      assert.equal(summary.hidden, false);
      assert.equal(summary.querySelector("h3")?.textContent, "Private title");
      submit.click();
      await tick();
      assert.ok(joined);
      assert.ok(dialog.signal.aborted);
    } else {
      assert.equal(summary.hidden, true);
      assert.equal(submit.hidden, true);
      assert.match(status.textContent ?? "", /owner declined/);
      assert.equal(joined, false);
    }
  });
}
