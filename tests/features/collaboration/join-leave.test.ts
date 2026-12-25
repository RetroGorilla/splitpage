import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountJoinDialog } from "../../../src/features/collaboration/join.ts";
import { mountLeaveDialog } from "../../../src/features/collaboration/leave.ts";
import { mountShareDialog } from "../../../src/features/collaboration/mount.ts";
import { mountPasswordDialog } from "../../../src/features/collaboration/password-dialog.ts";
import { PERSON_COLORS } from "../../../src/core/document/person-colors.ts";
import { createCollaborationState } from "../../../src/application/collaboration/state.ts";

const confirmedRelay = { connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: true };

function leaveCollaboration(serverSaved: boolean) {
  const collaboration = createCollaborationState();
  collaboration.enter({ relay: { ...confirmedRelay, serverSaved } });
  return collaboration;
}

for (const [name, mount, first, last] of [
  ["Join", () => mountJoinDialog({
    editor: () => "Anonymous",
    identity: { myColor: () => "", setCommentAuthor() {}, setMyColor() {} },
    check: async () => ({ kind: "failed", reason: "bad-link" }), settled() {}
  }).dispose, "#join-script-link", "[type=submit]"],
  ["Leave", () => mountLeaveDialog({ collaboration: leaveCollaboration(true), leave: async () => true, saveCopy: async () => true }).dispose,
    "[data-dialog-cancel]", "[data-leave-script]"],
  ["Share", () => mountShareDialog({
    address: async () => null, share: async () => ({ kind: "not-configured" }), copy: async () => {}, settings() {}
  }), "[data-share=close]", "[data-share=close]"],
  ["Password", () => mountPasswordDialog({ title: "Change password", submit: "Save password", save: async () => null }).dispose,
    "input", "[type=submit]"]
] as const) {
  test(name + " wraps Tab and restores the trigger on Escape", t => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    t.after(() => trigger.remove());
    trigger.focus();
    const dispose = mount();
    t.after(dispose);
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.getAttribute("aria-modal"), "true");
    const view = document.defaultView;
    assert.ok(view);
    const key = (key: string, shiftKey = false) => document.activeElement?.dispatchEvent(
      new view.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, dialog.querySelector(first));
    key("Tab", true);
    assert.equal(document.activeElement, dialog.querySelector(last));
    key("Tab");
    assert.equal(document.activeElement, dialog.querySelector(first));
    key("Escape");
    assert.equal(dialog.isConnected, false);
    assert.equal(document.activeElement, trigger);
  });
}

test("disposing a closed Share dialog again leaves focus where the writer moved it", t => {
  const trigger = document.createElement("button"), cell = document.createElement("textarea");
  document.body.append(trigger, cell);
  t.after(() => { trigger.remove(); cell.remove(); });
  trigger.focus();
  const dispose = mountShareDialog({
    address: async () => null, share: async () => ({ kind: "not-configured" }), copy: async () => {}, settings() {}
  });
  dispose();
  cell.focus();
  dispose();
  assert.equal(document.activeElement, cell);
});

for (const [how, press] of [
  ["Cancel", () => { document.querySelector<HTMLButtonElement>("[data-share=close]")?.click(); }],
  ["Escape", () => {
    const view = document.defaultView;
    assert.ok(view);
    document.activeElement?.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  }]
] as const) {
  test(how + " during a Share upload cancels it and keeps the dialog until it has stopped", async t => {
    let upload: AbortSignal | undefined;
    let stop: () => void = () => {};
    const dispose = mountShareDialog({
      address: async () => "ws://relay.example", copy: async () => {}, settings() {},
      share: (_address, signal) => {
        upload = signal;
        return new Promise(resolve => { stop = () => resolve({ kind: "cancelled" }); });
      }
    });
    t.after(dispose);
    await Promise.resolve();
    document.querySelector<HTMLButtonElement>("[data-share=start]")?.click();
    assert.equal(upload?.aborted, false);
    press();
    assert.equal(upload?.aborted, true);
    assert.ok(document.querySelector("#share-script-modal"), "the dialog waits for the upload to stop");
    assert.equal(document.querySelector("#share-script-status")?.textContent, "Cancelling upload…");
    assert.equal(document.querySelector<HTMLButtonElement>("[data-share=close]")?.disabled, true);
    stop();
    await new Promise(setImmediate);
    assert.equal(document.querySelector("#share-script-modal"), null);
  });
}

test("closing the Share dialog with its page cancels the upload", async t => {
  let upload: AbortSignal | undefined;
  const dispose = mountShareDialog({
    address: async () => "ws://relay.example", copy: async () => {}, settings() {},
    share: (_address, signal) => {
      upload = signal;
      return new Promise(() => {});
    }
  });
  t.after(dispose);
  await Promise.resolve();
  document.querySelector<HTMLButtonElement>("[data-share=start]")?.click();
  assert.equal(upload?.aborted, false);
  const view = document.defaultView;
  assert.ok(view);
  view.dispatchEvent(new view.Event("pagehide"));
  assert.equal(upload?.aborted, true);
  assert.equal(document.querySelector("#share-script-modal"), null);
});

test("the Join screen shows the preview, saves identity and cancels the active download", async t => {
  const names: string[] = [], colours: (string | null)[] = [];
  let cancelled = false;
  t.after(mountJoinDialog({
    editor: () => "Anonymous",
    identity: {
      myColor: () => "", setCommentAuthor: name => { names.push(name); }, setMyColor: colour => { colours.push(colour); }
    },
    check: async () => ({
      kind: "ready", title: "Shared scene", beats: 4, pictures: 2,
      join(signal, progress) {
        progress(2);
        return new Promise(resolve => signal.addEventListener("abort", () => {
          cancelled = true;
          resolve("cancelled");
        }, { once: true }));
      }
    }),
    settled: () => {}
  }, { kind: "browser", invitation: false }).dispose);
  await Promise.resolve();
  assert.equal(document.querySelector("#join-script-summary h3")?.textContent, "Shared scene");
  assert.equal(document.querySelector("#join-script-summary p")?.textContent, "4 beats · 2 pictures");
  assert.equal(document.querySelectorAll(".swatch-dot").length, PERSON_COLORS.length);
  const name = document.querySelector<HTMLInputElement>("#join-script-name");
  const colour = document.querySelectorAll<HTMLInputElement>("input[name=join-colour]")[1];
  assert.ok(name && colour);
  name.value = "  Guest Editor  ";
  colour.checked = true;
  document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]")?.click();
  assert.deepEqual(names, ["Guest Editor"]);
  assert.deepEqual(colours, [PERSON_COLORS[1]]);
  assert.match(document.querySelector("[role=status]")?.textContent ?? "", /Downloading pictures.*2 remaining/);
  document.querySelector<HTMLButtonElement>("[data-dialog-cancel]")?.click();
  assert.equal(cancelled, true);
  assert.equal(document.querySelector("#join-script-modal"), null);
});

for (const [reason, message] of [
  ["bad-link", "This invitation link is invalid."],
  ["invitation-revoked", "This invitation link has been reset or revoked."],
  ["script-deleted", "This shared script was deleted."],
  ["unsupported-version", "This shared script needs a newer version of Splitpage."],
  ["relay-unreachable", "Could not reach the relay."],
  ["script-too-large-for-connection", "This script is too large to load over this connection."]
] as const) {
  test("the Join screen explains " + reason, async t => {
    t.after(mountJoinDialog({
      editor: () => "Guest Editor",
      identity: { myColor: () => "", setCommentAuthor() {}, setMyColor() {} },
      check: async () => ({ kind: "failed", reason }),
      settled: () => {}
    }, { kind: "browser", invitation: false }).dispose);
    await Promise.resolve();
    assert.ok(document.querySelector("#join-script-status")?.textContent?.startsWith(message));
    const retryable = reason === "relay-unreachable" || reason === "script-too-large-for-connection";
    assert.equal(document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]")?.hidden, !retryable);
  });
}

for (const [reason, message] of [
  ["password-changed", "The link password changed. Re-enter it to reconnect."],
  ["device-limit", "Too many guest devices are connected to this script. Wait a moment and try again."],
  ["password-rate-limited", "Too many password attempts. Wait a minute and try again."]
] as const) {
  test("Join and Re-enter password explain " + reason, async t => {
    const request = { kind: "browser", invitation: { script: "script", token: "a".repeat(43) } } as const;
    const join = mountJoinDialog({
      editor: () => "Guest Editor",
      identity: { myColor: () => "", setCommentAuthor() {}, setMyColor() {} },
      check: async (_invite, _signal, password) => ({
        kind: "failed", reason: password === undefined ? "password-changed" : reason
      }),
      settled() {}
    }, request);
    t.after(join.dispose);
    await Promise.resolve();
    const field = document.querySelector<HTMLInputElement>("#join-script-password");
    const submit = document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");
    assert.ok(field && submit);
    assert.equal(document.querySelector("#join-script-status")?.textContent, "");
    field.value = "Previous password";
    submit.click();
    await Promise.resolve();
    assert.equal(document.querySelector("#join-script-status")?.textContent, message);
    assert.equal(document.activeElement, field);
    assert.equal(submit.textContent, "Check password");
    join.dispose();

    const recovery = mountPasswordDialog({
      title: "Re-enter password", submit: "Reconnect",
      recovery: { check: async () => "password-required" }, save: async () => reason
    });
    t.after(recovery.dispose);
    await Promise.resolve();
    await Promise.resolve();
    const retry = recovery.part("input") as HTMLInputElement;
    retry.value = "Previous password";
    (recovery.part("[type=submit]") as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(recovery.part("[role=status]").textContent, message);
    assert.equal(document.activeElement, retry);
  });
}

for (const [reason, message] of [
  ["declined", "The owner declined your request to join."],
  ["expired", "Your request expired. Open the invitation again to make a new request."],
  ["request-limit", "This script has too many approval requests. Try again later."],
  ["password-save-failed", "Could not save the new access on this device. Check your storage and try again."]
] as const) {
  test("Re-enter password explains " + reason + " and retries approval without a password", { timeout: 5000 }, async t => {
    let answer!: (reason: string | null) => void;
    const check = t.mock.fn((_signal: AbortSignal, waiting: () => void) => new Promise<string | null>(resolve => {
      waiting();
      answer = resolve;
    }));
    const recovery = mountPasswordDialog({
      title: "Re-enter password", submit: "Reconnect",
      recovery: { check },
      save: async () => null
    });
    t.after(recovery.dispose);
    await Promise.resolve();
    const status = recovery.part("[role=status]");
    assert.equal(status.textContent, "Waiting for the owner to approve this device.");
    answer(reason);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(status.textContent, message);
    const submit = recovery.part("[type=submit]") as HTMLButtonElement;
    assert.equal(submit.textContent, "Reconnect");
    assert.equal(document.activeElement, submit);
    submit.click();
    assert.equal(check.mock.callCount(), 2);
    assert.equal(status.textContent, "Waiting for the owner to approve this device.");
  });
}

test("Leave only disconnects after Save a copy first succeeds", async t => {
  const leave = t.mock.fn(async () => true);
  let saved = false;
  t.after(mountLeaveDialog({ collaboration: leaveCollaboration(false), leave, saveCopy: async () => saved }).dispose);
  const button = document.querySelector<HTMLButtonElement>("[data-save-copy]");
  assert.ok(button);
  assert.equal(button.textContent, "Save a copy first…");
  button.click();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 0);
  assert.equal(button.disabled, false);
  saved = true;
  button.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 1);
  assert.equal(document.querySelector("#leave-script-modal"), null);
});

for (const serverSaved of [false, true]) test(`Leave warns only without a server confirmation and still allows departure (serverSaved=${serverSaved})`, async t => {
  const leave = t.mock.fn(async () => true);
  const saveCopy = t.mock.fn(async () => true);
  const dialog = mountLeaveDialog({ collaboration: leaveCollaboration(serverSaved), leave, saveCopy });
  t.after(dialog.dispose);
  const warning = document.querySelector<HTMLElement>("#leave-script-warning");
  assert.ok(warning);
  assert.equal(warning.hidden, serverSaved);
  assert.equal(warning.textContent, "Some of your work may only be on this device. Save a copy first to keep it.");
  assert.equal(document.querySelector('[role="dialog"]')?.getAttribute("aria-describedby"), serverSaved ? null : "leave-script-warning");
  assert.equal(document.querySelector("[data-save-copy]")?.textContent, "Save a copy first…");
  const button = document.querySelector<HTMLButtonElement>("[data-leave-script]");
  assert.ok(button);
  assert.equal(button.disabled, false);
  button.click();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 1);
  assert.equal(saveCopy.mock.callCount(), 0);
  assert.equal(dialog.signal.aborted, true);
});

test("Cancel on an unconfirmed Leave keeps the shared session and its copy untouched", async t => {
  const collaboration = createCollaborationState();
  collaboration.enter({ relay: { connected: false, firstSyncDone: false, pendingChangeCount: 1, serverSaved: false } });
  const before = collaboration.snapshot();
  const leave = t.mock.fn(async () => true);
  const saveCopy = t.mock.fn(async () => true);
  const dialog = mountLeaveDialog({ collaboration, leave, saveCopy });
  t.after(dialog.dispose);
  assert.equal(document.querySelector<HTMLElement>("#leave-script-warning")?.hidden, false);
  document.querySelector<HTMLButtonElement>("[data-dialog-cancel]")?.click();
  await Promise.resolve();
  assert.equal(dialog.signal.aborted, true);
  assert.equal(document.querySelector("#leave-script-modal"), null);
  assert.equal(leave.mock.callCount(), 0);
  assert.equal(saveCopy.mock.callCount(), 0);
  assert.equal(collaboration.snapshot(), before);
  assert.equal(collaboration.snapshot().active, true);

  const again = mountLeaveDialog({ collaboration, leave, saveCopy });
  t.after(again.dispose);
  assert.equal(document.querySelector<HTMLElement>("#leave-script-warning")?.hidden, false);
  document.querySelector<HTMLButtonElement>("[data-leave-script]")?.click();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 1);
  assert.equal(again.signal.aborted, true);
});

test("an open Leave dialog updates its warning until the user leaves", async t => {
  const collaboration = leaveCollaboration(true);
  const leave = t.mock.fn(async () => true);
  const saveCopy = t.mock.fn(async () => true);
  const dialog = mountLeaveDialog({ collaboration, leave, saveCopy });
  t.after(dialog.dispose);
  const panel = document.querySelector('#leave-script-modal [role="dialog"]');
  const warning = document.querySelector<HTMLElement>("#leave-script-warning");
  const button = document.querySelector<HTMLButtonElement>("[data-leave-script]");
  assert.ok(panel && warning && button);
  assert.equal(warning.hidden, true);

  const disconnected = { connected: false, firstSyncDone: false, pendingChangeCount: 1, serverSaved: false };
  collaboration.setRelay(disconnected);
  assert.equal(warning.hidden, false);
  assert.equal(panel.getAttribute("aria-describedby"), warning.id);
  assert.equal(button.disabled, false);

  collaboration.setRelay(confirmedRelay);
  assert.equal(warning.hidden, true);
  assert.equal(panel.hasAttribute("aria-describedby"), false);
  collaboration.setRelay(disconnected);
  assert.equal(warning.hidden, false);
  button.click();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 1);
  assert.equal(saveCopy.mock.callCount(), 0);
  assert.equal(dialog.signal.aborted, true);
  assert.equal(warning.isConnected, false);

  collaboration.setRelay(confirmedRelay);
  assert.equal(warning.hidden, false);
});

test("cancelling the file-copy choice leaves the Leave dialog open without an error", async t => {
  const leave = t.mock.fn(async () => "cancelled" as const);
  const dialog = mountLeaveDialog({ collaboration: leaveCollaboration(true), leave, saveCopy: async () => true });
  t.after(dialog.dispose);
  const button = document.querySelector<HTMLButtonElement>("[data-leave-script]");
  assert.ok(button);
  button.click();
  await Promise.resolve();
  assert.equal(leave.mock.callCount(), 1);
  assert.equal(dialog.signal.aborted, false);
  assert.equal(button.disabled, false);
  assert.equal(document.activeElement, button);
  assert.equal(document.querySelector("#leave-script-modal [role=status]")?.textContent, "");
});

test("Try again checks the original browser invitation and joins after recovery", async t => {
  const request = { kind: "browser", invitation: { script: "script", token: "a".repeat(43) } } as const;
  let reachable = false;
  const join = t.mock.fn(async () => null);
  t.after(mountJoinDialog({
    editor: () => "Guest Editor",
    identity: { myColor: () => "", setCommentAuthor() {}, setMyColor() {} },
    async check(invite) {
      assert.equal(invite, request);
      return reachable ? { kind: "ready", title: "Shared scene", beats: 1, pictures: 0, join }
        : { kind: "failed", reason: "relay-unreachable" };
    },
    settled() {}
  }, request).dispose);
  await Promise.resolve();
  const submit = document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");
  assert.ok(submit);
  assert.equal(submit.textContent, "Try again");
  assert.equal(submit.hidden, false);
  reachable = true;
  submit.click();
  await Promise.resolve();
  assert.equal(submit.textContent, "Join script");
  assert.equal(document.querySelector("#join-script-summary h3")?.textContent, "Shared scene");
  submit.click();
  await Promise.resolve();
  assert.equal(join.mock.callCount(), 1);
  assert.equal(document.querySelector("#join-script-modal"), null);
});
