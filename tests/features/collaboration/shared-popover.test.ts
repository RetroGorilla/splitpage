import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import type { SharingChange, SharingPeople } from "../../../shared/collaboration-sharing.ts";
import type { TransferOffer } from "../../../shared/collaboration-ownership.ts";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { mountSharedPopover } from "../../../src/features/collaboration/shared-popover.ts";
import type { OwnershipAction, SharedPopoverPorts } from "../../../src/features/collaboration/ports.ts";
import type { PresencePeer } from "../../../src/application/collaboration/presence.ts";
import { changeSet } from "../../../src/application/session/change-set.ts";
import type { SessionListener } from "../../../src/application/session/document-session.ts";
import { deriveDocumentNumbering } from "../../../src/core/document/numbering.ts";
import { mountPresenceView } from "../../../src/features/collaboration/presence.ts";
import { cssAttr } from "../../../src/features/common/dom.ts";
import { fakePresenceView, fakeSharedPopover } from "../fakes.ts";
import { viewHarness } from "../view-harness.ts";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

function setup(t: TestContext, overrides: Partial<SharedPopoverPorts> = {}) {
  const h = viewHarness();
  const realm = globalThis as unknown as Record<string, unknown>;
  const saved = { window: realm.window, document: realm.document, HTMLElement: realm.HTMLElement };
  Object.assign(realm, { window: h.window, document: h.document, HTMLElement: h.window.HTMLElement });
  const open = new WeakSet<Element>();
  const matches = h.window.HTMLElement.prototype.matches;
  Object.defineProperty(h.window.HTMLElement.prototype, "matches", {
    value(this: HTMLElement, selector: string) {
      return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
    }
  });
  h.window.HTMLElement.prototype.showPopover = function () { open.add(this); this.style.display = "block"; };
  h.window.HTMLElement.prototype.hidePopover = function () { open.delete(this); this.style.display = ""; };
  const { collaboration, ports, management, receivePeers } = fakeSharedPopover({
    document: { numbering: () => deriveDocumentNumbering({ rows: [{ id: "a" }, { id: "b" }] }), onChange: () => () => {} },
    ...overrides
  });
  const popover = mountSharedPopover(ports);
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; popover.dispose(); } };
  t.after(() => { dispose(); Object.assign(realm, saved); h.window.close(); });
  const button = (action: string): HTMLButtonElement => {
    const control = h.document.querySelector<HTMLButtonElement>(`[data-sharing="${action}"]`);
    assert.ok(control, action);
    return control;
  };
  const connect = () => collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 0, serverSaved: false });
  collaboration.enter();
  return { ...h, popover, dispose, button, connect, collaboration, presence: ports.presence, management, receivePeers };
}

test("Sharing & people sends policy, member role and approval changes using the displayed choices", async t => {
  const changes: SharingChange[] = [];
  let current: SharingPeople = {
    policy: "link", members: [{ accountId: "account", displayName: "<Member>", level: "editor" }],
    requests: [{ id: "device", displayName: "Applicant" }, { id: "other", displayName: "Second applicant" }]
  };
  const h = setup(t, {
    membership: () => ({ role: "owner", link: null }),
    async people(change) {
      if (change) {
        changes.push(change);
        if (change[0] === "policy") current = { ...current, policy: change[1] };
        if (change[0] === "request" && change[1] === "other") throw new Error("Request was already decided.");
      }
      return current;
    }
  });
  h.connect();
  h.popover.open();
  const details = h.document.querySelector<HTMLDetailsElement>("[data-sharing-people] details");
  assert.ok(details);
  details.open = true;
  details.dispatchEvent(new h.window.Event("toggle"));
  await tick();
  assert.match(details.textContent ?? "", /Approving a device without an account does not verify/);
  assert.equal(details.querySelector("[data-member]")?.textContent?.includes("<Member>"), true);
  function control(selector: string): HTMLElement {
    const element = details?.querySelector<HTMLElement>(selector);
    assert.ok(element, selector);
    return element;
  }
  const select = (selector: string, value: string) => {
    const element = control(selector) as HTMLSelectElement;
    element.value = value;
    element.dispatchEvent(new h.window.Event("change", { bubbles: true }));
  };
  select("[data-policy]", "approval");
  await tick();
  select("[data-member] select", "viewer");
  await tick();
  control("[data-remove]").click();
  await tick();
  select('[data-request="device"] select', "viewer");
  control('[data-request="device"] [data-approve]').click();
  await tick();
  control('[data-request="other"] [data-decline]').click();
  await tick();
  assert.deepEqual(changes, [["policy", "approval"], ["member", "account", "viewer"], ["member", "account", null],
    ["request", "device", "viewer"], ["request", "other", null]]);
  assert.match(details.querySelector("[role=status]")?.textContent ?? "", /Refresh to check whether another owner has decided it/);
  h.collaboration.setRefusal("access-removed");
  assert.equal(details.closest<HTMLElement>("[data-sharing-people]")?.hidden, true);
});

test("Stop sharing closes the popover and says so", async t => {
  const stopped: string[] = [];
  let leave = (): void => {};
  const h = setup(t, {
    membership: () => ({ role: "owner", link: null }),
    manage: async operation => { if (operation === "stop") leave(); },
    ownership: {
      accountScopeAvailable: () => true,
      read: async () => ({ script: null, owner: null, incoming: null }),
      change: async () => ({ reason: "unavailable" })
    },
    stopped: () => { stopped.push("stopped"); }
  });
  leave = () => h.collaboration.leave();
  h.connect();
  h.popover.open();
  await tick();
  h.button("stop").click();
  await tick();
  assert.equal(h.el("shared-popover").matches(":popover-open"), false);
  assert.deepEqual(stopped, ["stopped"]);
});

test("the Shared popover offers the browser's desktop handoff URL without a renderer referrer", t => {
  const href = "splitpage://open?deployment=relay-1&script=script_2";
  const h = setup(t, { desktopHandoff: () => href });
  h.popover.open();
  const link = h.document.querySelector<HTMLAnchorElement>('a[data-sharing="desktop-handoff"]');
  assert.ok(link);
  assert.equal(link.textContent, "Open in the desktop app");
  assert.equal(link.hidden, false);
  assert.equal(link.getAttribute("href"), href);
  assert.equal(link.rel, "noreferrer");
});

const ownershipOffer: TransferOffer = {
  id: "offer", scriptId: "script", from: { accountId: "sender", displayName: "<Sam>" },
  to: { accountId: "recipient", displayName: "<Sam>" }, createdAt: 1, expiresAt: 2, status: "pending"
};

function requiredControl(host: ParentNode, selector: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(selector);
  assert.ok(element, selector);
  return element;
}

test("Sharing & people claims legacy ownership, offers it, and cancels the pending transfer", async t => {
  let claimed = false, allowRestore = false, allowNaming = false;
  let outgoing: TransferOffer | null = null;
  const actions: OwnershipAction[] = [];
  const h = setup(t, {
    membership: () => ({ role: "owner", link: null, editorsCanName: allowNaming }),
    manage: async operation => { if (operation === "allow-naming") allowNaming = true; },
    people: async () => ({ policy: "link", requests: [], members: claimed ? [{ ...ownershipOffer.from, level: "owner" }] : [] }),
    confirm: () => false,
    ownership: {
      accountScopeAvailable: () => true,
      read: async () => ({ script: { id: "script", title: "Working script" }, incoming: [], owner: {
        canClaim: !claimed, canOffer: claimed, editorsCanRestore: allowRestore, outgoing
      } }),
      async change(action) {
        actions.push(action);
        if (action[0] === "claim") { claimed = true; return "claimed"; }
        if (action[0] === "offer") { outgoing = ownershipOffer; return "offered"; }
        if (action[0] === "cancel") { outgoing = { ...ownershipOffer, status: "cancelled" }; return "cancelled"; }
        if (action[0] === "restore-permission") { allowRestore = action[1]; return "permission-updated"; }
        throw new Error("Unexpected action.");
      }
    }
  });
  h.connect();
  h.popover.open();
  const details = requiredControl(h.document, "[data-sharing-people] details") as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new h.window.Event("toggle"));
  await tick();
  const button = (selector: string) => requiredControl(details, selector);
  const status = () => details.querySelector("[role=status]")?.textContent;
  const restore = button("[data-restore-permission]");
  const naming = h.button("naming");
  const claim = button("[data-ownership-claim]");
  assert.equal(naming.getAttribute("aria-checked"), "false");
  assert.equal(restore.getAttribute("aria-checked"), "false");
  naming.click();
  await tick();
  assert.equal(naming.getAttribute("aria-checked"), "true");
  assert.equal(restore.getAttribute("aria-checked"), "false");
  restore.click();
  await tick();
  assert.equal(restore.getAttribute("aria-checked"), "true");
  assert.equal(naming.getAttribute("aria-checked"), "true");
  assert.equal(claim.hidden, false);
  claim.click();
  await tick();
  assert.equal(claim.hidden, true);
  assert.equal(status(), "This script now belongs to your account.");

  const send = button("[data-ownership-send]");
  send.click();
  assert.equal(status(), "Enter the recipient’s account ID.");
  const recipient = requiredControl(details, "[data-ownership-account]") as HTMLInputElement;
  recipient.value = "recipient";
  send.click();
  await tick();
  assert.equal(status(), "Ownership offered.");
  assert.match(details.querySelector("[data-ownership-outgoing]")?.textContent ?? "", /Working script \(script\).*<Sam> \(sender\) to <Sam> \(recipient\)/);
  recipient.value = "different";
  send.click();
  button("[data-ownership-cancel]").click();
  await tick();
  assert.equal(status(), "Ownership offer cancelled.");
  assert.equal(details.querySelector("[data-ownership-cancel]"), null);
  assert.deepEqual(actions, [["restore-permission", true], ["claim"], ["offer", "recipient"], ["cancel"]]);
});

test("signed-in recipients see ownership offers without a shared script and can decline or accept", async t => {
  const actions: OwnershipAction[] = [];
  let refused = "not-hosting" as "not-hosting" | "hosting-limit" | "accepted";
  const pending = { ...ownershipOffer, id: "pending" };
  const offers: TransferOffer[] = [pending, ...(["expired", "replaced", "cancelled", "revoked", "accepted", "declined"] as const)
    .map(status => ({ ...ownershipOffer, id: status, status }))];
  const h = setup(t, {
    people: async () => { throw new Error("should not ask for owner controls"); },
    ownership: {
      accountScopeAvailable: () => true,
      read: async () => ({ script: null, owner: null, incoming: offers }),
      async change(action) {
        actions.push(action);
        if (action[0] === "accept" && refused !== "accepted") return { reason: refused };
        if (action[0] === "accept") { offers[0] = { ...pending, status: "accepted" }; return "opened"; }
        return "declined";
      }
    }
  });
  h.collaboration.leave();
  h.popover.open();
  await tick();
  const details = requiredControl(h.document, "[data-sharing-people] details") as HTMLDetailsElement;
  assert.equal(details.open, true);
  assert.equal(h.document.querySelector("#shared-pill"), null);
  const row = (id: string) => requiredControl(details, `[data-ownership-entry=${id}]`);
  assert.match(row("pending").textContent ?? "", /Script ID script.*<Sam> \(sender\) to <Sam> \(recipient\)/);
  for (const [state, message] of [["expired", "offer expired"], ["replaced", "made a different offer"],
    ["cancelled", "cancelled this offer"], ["revoked", "no longer available"], ["accepted", "was accepted"], ["declined", "was declined"]] as const) {
    assert.ok(row(state).textContent?.includes(message));
    assert.equal(row(state).querySelector('[data-ownership-decision="accept"]'), null);
  }
  const click = (id: string, decision: string) => requiredControl(row(id), `[data-ownership-decision=${decision}]`).click();
  const status = () => details.querySelector("[role=status]")?.textContent;
  click("pending", "decline");
  await tick();
  assert.equal(status(), "Ownership offer declined.");
  click("pending", "accept");
  await tick();
  assert.match(status() ?? "", /can’t host shared scripts/);
  refused = "hosting-limit";
  click("pending", "accept");
  await tick();
  assert.match(status() ?? "", /reached its limit of shared scripts/);
  refused = "accepted";
  click("pending", "accept");
  await tick();
  assert.equal(status(), "You now own this script.");
  assert.deepEqual(actions, [["decline", pending], ["accept", pending], ["accept", pending], ["accept", pending]]);
});

test("the Shared popover hides the handoff when the app supplies no desktop URL", t => {
  const h = setup(t);
  h.popover.open();
  const link = h.document.querySelector<HTMLAnchorElement>('a[data-sharing="desktop-handoff"]');
  assert.ok(link?.hidden);
  assert.equal(link.getAttribute("href"), null);
});

test("a guest sees no owner controls, and removal hides owner controls and describes the retained work", t => {
  let role: "guest" | "owner" = "guest";
  const h = setup(t, { membership: () => ({ role, link: null }) });
  h.connect();
  h.popover.open();
  const ownerControls = ["reset", "password", "stop"];
  assert.ok(ownerControls.every(action => h.button(action).hidden));
  assert.equal(h.button("copy").hidden, false);
  assert.equal(h.el("shared-copy-hint").hidden, true);
  assert.equal(h.button("save").textContent, "Save a copy…");
  role = "owner";
  h.collaboration.setRelay({ connected: true, firstSyncDone: true, pendingChangeCount: 1, serverSaved: false });
  assert.ok(ownerControls.every(action => !h.button(action).hidden));
  h.collaboration.setRefusal("script-deleted");
  assert.ok(["copy", ...ownerControls].every(action => h.button(action).hidden));
  assert.equal(h.document.querySelector("[data-connection]")?.textContent, "Access removed · local work kept");
  assert.equal(h.button("save").hidden, false);
  assert.equal(h.button("leave").hidden, false);
});

test("a viewer sees read-only status and can save a copy without owner controls", t => {
  let copies = 0;
  const h = setup(t, {
    membership: () => ({ role: "viewer", link: null }),
    saveCopy: () => { copies++; }
  });
  h.popover.open();
  assert.equal(h.document.querySelector("[data-connection]")?.textContent, "Viewer (read-only) · Offline");
  h.connect();
  assert.equal(h.document.querySelector("[data-connection]")?.textContent, "Viewer (read-only) · Connected");
  assert.ok(["copy", "reset", "password", "stop", "naming", "promote"].every(action => h.button(action).hidden));
  h.button("save").click();
  assert.equal(copies, 1);
});

for (const accountEditor of [false, true]) {
  test(`${accountEditor ? "an account" : "a link"} editor copies the link read at each click, only while online`, async t => {
    let link = "https://relay.example/?join=script#first";
    let reads = 0;
    const copied: string[] = [];
    const h = setup(t, {
      membership: () => ({ role: "guest", accountEditor, link: null }),
      async inviteLink() { reads++; return link; },
      async copy(text) { copied.push(await text); }
    });
    const status = h.el("shared-popover").querySelector("[role=status]");
    h.popover.open();
    assert.equal(h.button("copy").hidden, false);
    assert.equal(h.button("copy").disabled, true);
    h.fire(h.button("copy"), "click");
    await tick();
    assert.equal(reads, 0);
    h.connect();
    assert.equal(h.button("copy").disabled, false);
    h.button("copy").click();
    h.fire(h.button("copy"), "click");
    await tick();
    assert.equal(status?.textContent, "Link copied.");
    link = "https://relay.example/?join=script#after-reset";
    h.button("copy").click();
    await tick();
    assert.deepEqual(copied, ["https://relay.example/?join=script#first", "https://relay.example/?join=script#after-reset"]);
    assert.equal(reads, 2);
    assert.deepEqual(h.management, [], "an editor never asks for an owner operation");
  });
}

test("an editor is told to ask the owner when the relay has no link, and sees a failed read as a failed copy", async t => {
  let fail = false;
  const copied: string[] = [];
  const h = setup(t, {
    membership: () => ({ role: "guest", link: null }),
    async inviteLink() { if (fail) throw new Error("offline"); return null; },
    async copy(text) { copied.push(await text); }
  });
  const status = h.el("shared-popover").querySelector("[role=status]");
  h.connect();
  h.popover.open();
  h.button("copy").click();
  await tick();
  assert.equal(status?.textContent, "The link isn’t available yet. Ask the owner to open the Shared menu, then try again.");
  fail = true;
  h.button("copy").click();
  await tick();
  assert.equal(status?.textContent, "Could not copy the link.");
  assert.deepEqual(copied, []);
});

for (const change of ["access removed", "now a viewer", "left the script", "disposed", "menu closed"] as const) {
  test(`a link that arrives after the click is ${change === "menu closed" ? "still" : "not"} copied: ${change}`, async t => {
    const read = deferred<string | null>();
    const copied: string[] = [];
    let role: "guest" | "viewer" = "guest";
    let started = false;
    const h = setup(t, {
      membership: () => ({ role, link: null }),
      inviteLink: () => read.promise,
      async copy(text) { started = true; copied.push(await text); }
    });
    const status = h.el("shared-popover").querySelector("[role=status]");
    h.connect();
    h.popover.open();
    h.button("copy").click();
    assert.equal(started, true, "the clipboard write starts during the click");
    if (change === "access removed") h.collaboration.setRefusal("access-removed");
    else if (change === "now a viewer") role = "viewer";
    else if (change === "left the script") h.collaboration.leave();
    else if (change === "disposed") h.dispose();
    else h.button("close").click();
    read.resolve("https://relay.example/?join=script#late");
    await tick();
    assert.deepEqual(copied, change === "menu closed" ? ["https://relay.example/?join=script#late"] : []);
    assert.equal(status?.textContent, change === "menu closed" ? "Link copied." : "");
  });
}

test("an owner without a link sees the reset hint and cannot stop sharing offline", t => {
  const h = setup(t, { membership: () => ({ role: "owner", link: null }) });
  h.popover.open();
  assert.equal(h.button("copy").disabled, true);
  assert.equal(h.el("shared-copy-hint").hidden, false);
  assert.match(h.el("shared-copy-hint").textContent ?? "", /Use Reset link/);
  assert.equal(h.button("stop").disabled, true);
  assert.equal(h.el("shared-stop-hint").hidden, false);
  assert.match(h.el("shared-stop-hint").textContent ?? "", /Connect to the relay/);
  h.connect();
  assert.equal(h.button("stop").disabled, false);
  assert.equal(h.el("shared-stop-hint").hidden, true);
});

test("double-click while reset is in flight runs one request", async t => {
  const requests: string[] = [];
  const pending = deferred<undefined>();
  const h = setup(t, {
    membership: () => ({ role: "owner", link: null }),
    async manage(operation) {
      requests.push(operation);
      if (operation === "reset") await pending.promise;
    }
  });
  h.connect();
  h.popover.open();
  await new Promise<void>(resolve => setImmediate(resolve));
  h.button("reset").click();
  assert.equal(h.button("reset").disabled, true);
  h.fire(h.button("reset"), "click");
  assert.deepEqual(requests, ["check-link", "check-naming", "reset"]);
  pending.resolve(undefined);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(h.button("reset").disabled, false);
});

test("the password controls let a connected owner require or remove the password", async t => {
  let required = false;
  const h = setup(t, { membership: () => ({ role: "owner", link: null, passwordRequired: required }) });
  const button = h.button("password");
  const here = h.el("shared-here-title").parentElement;
  assert.equal(here?.hidden, true);
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, true);
  h.connect();
  h.popover.open();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(here?.hidden, false);
  assert.equal(here?.nextElementSibling, button.parentElement);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Require a password");
  button.click();
  const dialog = h.el("link-password-modal");
  const input = dialog.querySelector<HTMLInputElement>("input[type=password]");
  const form = dialog.querySelector<HTMLFormElement>("form");
  assert.ok(input && form);
  form.requestSubmit();
  assert.deepEqual(h.management, [["check-link"], ["check-naming"]]);
  input.value = "A link password";
  form.requestSubmit();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(h.management.at(-1), ["set-password", "A link password"]);
  assert.equal(input.value, "");
  required = true;
  h.popover.open();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(button.textContent, "Change password…");
  button.click();
  const remove = h.el("link-password-modal").querySelector<HTMLButtonElement>("[data-remove-password]");
  assert.ok(remove);
  assert.equal(remove.hidden, false);
  remove.click();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(h.management.at(-1), ["remove-password"]);
});

test("the naming switch is an owner control that follows the relay setting and turns naming on and off", async t => {
  let role: "guest" | "owner" = "guest";
  let editorsCanName: boolean | undefined = false;
  let fail = false;
  const requests: string[] = [];
  const h = setup(t, {
    membership: () => ({ role, link: null, ...(editorsCanName !== undefined && { editorsCanName }) }),
    async manage(operation) {
      requests.push(operation);
      if (fail && operation !== "check-link") throw new Error("refused");
      if (operation === "allow-naming") editorsCanName = true;
      if (operation === "forbid-naming") editorsCanName = false;
    }
  });
  const naming = h.button("naming");
  const status = h.el("shared-popover").querySelector("[role=status]");
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  h.popover.open();
  assert.equal(naming.hidden, true);
  role = "owner";
  editorsCanName = undefined;
  h.connect();
  assert.equal(naming.hidden, true);
  editorsCanName = false;
  h.button("close").click();
  h.popover.open();
  await settle();
  assert.equal(naming.hidden, false);
  assert.equal(naming.getAttribute("role"), "switch");
  assert.equal(naming.getAttribute("aria-checked"), "false");
  assert.equal(naming.textContent, "Editors can name versions");
  assert.equal(naming.disabled, false);
  naming.click();
  await settle();
  assert.deepEqual(requests.slice(-1), ["allow-naming"]);
  assert.equal(naming.getAttribute("aria-checked"), "true");
  assert.equal(status?.textContent, "Editors can now name versions.");
  naming.click();
  await settle();
  assert.deepEqual(requests.slice(-1), ["forbid-naming"]);
  assert.equal(naming.getAttribute("aria-checked"), "false");
  assert.equal(status?.textContent, "Only owners can name versions now.");
  fail = true;
  naming.click();
  await settle();
  assert.equal(naming.getAttribute("aria-checked"), "false");
  assert.equal(status?.textContent, "Could not change who can name versions.");
  h.collaboration.setRelay({ connected: false, firstSyncDone: false, pendingChangeCount: 0, serverSaved: false });
  assert.equal(naming.disabled, true);
  const before = requests.length;
  h.fire(naming, "click");
  assert.equal(requests.length, before);
  h.connect();
  h.collaboration.setRefusal("script-deleted");
  assert.equal(naming.hidden, true);
});

for (const failure of ["check-naming", "check-link"] as const) {
  test(`a failed ${failure} on open never stops the guest link check or Copy link`, async t => {
    const requests: string[] = [];
    const copied: string[] = [];
    let editorsCanName: boolean | undefined = true;
    const h = setup(t, {
      membership: () => ({ role: "owner", link: "https://relay.example/?join=script#guest",
        ...(editorsCanName !== undefined && { editorsCanName }) }),
      async manage(operation) {
        requests.push(operation);
        if (operation === "check-naming") editorsCanName = undefined;
        if (operation === failure) throw new Error("unsupported");
      },
      async copy(link) { copied.push(await link); }
    });
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    const status = h.el("shared-popover").querySelector("[role=status]");
    h.connect();
    h.popover.open();
    await settle();
    assert.deepEqual(requests, ["check-link", "check-naming"]);
    assert.equal(h.button("naming").hidden, true);
    assert.equal(status?.textContent, failure === "check-link" ? "Could not check the guest link." : "");
    h.button("copy").click();
    await settle();
    assert.deepEqual(requests.slice(2), ["check-link"]);
    if (failure === "check-link") {
      assert.deepEqual(copied, []);
      assert.equal(status?.textContent, "Could not copy the link.");
    } else {
      assert.deepEqual(copied, ["https://relay.example/?join=script#guest"]);
      assert.equal(status?.textContent, "Link copied.");
    }
  });
}

test("promotion availability starts hidden on every open and ignores an earlier check", async t => {
  const checks: ReturnType<typeof deferred<boolean>>[] = [];
  const h = setup(t, {
    membership: () => ({ role: "guest", link: null }),
    canManage() { const check = deferred<boolean>(); checks.push(check); return check.promise; }
  });
  h.popover.open();
  checks[0]?.resolve(true);
  await Promise.resolve();
  assert.equal(h.button("promote").hidden, false);

  h.button("close").click();
  h.popover.open();
  assert.equal(h.button("promote").hidden, true);
  h.button("close").click();
  h.popover.open();
  checks[1]?.resolve(true);
  checks[2]?.resolve(false);
  await Promise.resolve();
  assert.equal(checks.length, 3);
  assert.equal(h.button("promote").hidden, true);
});

test("the top bar and Here now jump to the latest position, and Shared still opens its details", t => {
  const first = { name: "Ada Gray", color: "#80BDFB", view: "split", beat: "a", side: "audioText", caret: null } as const;
  const peers: PresencePeer[] = [1, 2, 3, 4].map(clientId => ({ clientId, ...first }));
  let notify = () => {};
  const jumps: [string, string][] = [];
  const h = setup(t, {
    presence: {
      peers: () => peers.slice(),
      onChange(listener) { notify = listener; return () => {}; }
    },
    revealBeat(id, side) { jumps.push([id, side]); return null; },
    open() { h.popover.open(); }
  });
  h.connect();
  const avatars = h.document.querySelector("#shared-pill + .shared-avatars");
  assert.ok(avatars);
  assert.equal(avatars.querySelectorAll("button .person-avatar").length, 3);
  assert.match(avatars.textContent ?? "", /\+1$/);
  const initial = avatars.querySelector("button");
  assert.ok(initial);
  assert.equal(initial.getAttribute("aria-label"), "Jump to Ada Gray");
  initial.click();
  assert.deepEqual(jumps, [["a", "audioText"]]);
  assert.equal(h.el("shared-popover").matches(":popover-open"), false);
  h.el("shared-pill").click();
  assert.equal(h.el("shared-popover").matches(":popover-open"), true);
  const button = h.document.querySelector<HTMLButtonElement>("[data-here-now] button");
  assert.ok(button);
  peers[0] = { clientId: 1, ...first, beat: "b", side: "visualText" };
  notify();
  assert.equal(h.document.querySelector("[data-here-now] button"), button);
  assert.equal(avatars.querySelector("button"), initial);
  button.click();
  assert.deepEqual(jumps, [["a", "audioText"], ["b", "visualText"]]);
  initial.focus();
  peers.pop();
  notify();
  assert.equal(h.document.activeElement, initial);
  peers[0] = { clientId: 1, ...first, beat: null, side: null };
  notify();
  assert.equal(initial.disabled, true);
  assert.equal(initial.getAttribute("aria-label"), "Ada Gray · No beat selected");
  assert.equal(h.document.activeElement, h.el("shared-pill"));
  initial.click();
  assert.equal(jumps.length, 2);
});

test("in the Writer a focused person icon that goes hands focus to the nearest icon, then to the Writer, and presence keeps sampling", t => {
  const h = setup(t);
  const realm = globalThis as unknown as Record<string, unknown>;
  const savedCss = realm.CSS;
  realm.CSS = { escape: cssAttr };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  h.el("writer").hidden = false;
  const writer = h.el("writer-doc");
  writer.classList.add("is-flow");
  writer.tabIndex = 0;
  writer.innerHTML = '<span class="wr-beat" data-id="a" data-field="audioText">First</span><span class="wr-beat" data-id="b" data-field="audioText">Second</span>';
  const { ports: view, published } = fakePresenceView({ collaboration: h.collaboration, presence: h.presence });
  const stop = mountPresenceView(view);
  t.after(() => { stop(); realm.CSS = savedCss; });
  h.connect();
  const person = (clientId: number, name: string, beat: string | null): PresencePeer =>
    ({ clientId, name, color: "#80BDFB", view: beat ? "split" : "present", beat, side: beat ? "audioText" : null, caret: null });
  h.receivePeers([person(1, "Ada Gray", "a"), person(2, "Bo Lee", "b"), person(3, "Cy Park", "a")]);
  const [first, second, third] = h.document.querySelectorAll<HTMLButtonElement>(".shared-avatar-jump");
  const [beatA, beatB] = writer.children;
  assert.ok(first && second && third && beatA && beatB);
  writer.focus();
  h.document.getSelection()?.collapse(beatA.firstChild, 2);
  h.document.dispatchEvent(new h.window.Event("selectionchange"));
  t.mock.timers.tick(100);
  const onA = { name: "Ada", color: "#80BDFB", view: "writer", beat: "a", side: "audioText", caret: null };
  assert.deepEqual(published.at(-1), onA);

  second.focus();
  h.receivePeers([person(1, "Ada Gray", "a"), person(3, "Cy Park", "a")]);
  assert.equal(h.document.activeElement, third, "the next icon takes focus when the focused person leaves");
  h.receivePeers([person(1, "Ada Gray", "a"), person(3, "Cy Park", null)]);
  assert.equal(h.document.activeElement, first, "the previous icon takes focus when the focused one is disabled");
  t.mock.timers.tick(100);
  assert.deepEqual(published.at(-1), onA, "other people still see the Writer beat while an icon has focus");

  const count = published.length;
  h.receivePeers([person(3, "Cy Park", null)]);
  assert.equal(h.document.activeElement, writer, "with no icon to jump to, focus returns to the Writer");
  t.mock.timers.tick(100);
  assert.equal(published.length, count + 1, "presence samples again at once");
  assert.equal(published.at(-1)?.view, "writer");
  h.document.getSelection()?.collapse(beatB.firstChild, 1);
  h.document.dispatchEvent(new h.window.Event("selectionchange"));
  t.mock.timers.tick(100);
  assert.deepEqual(published.at(-1), { ...onA, beat: "b" }, "and follows the caret again");
});

test("deleting a peer's beat disables both jump buttons before the next presence update", t => {
  let rows = [{ id: "a" }];
  let changed: SessionListener = () => {};
  const jumps: string[] = [];
  const h = setup(t, {
    document: {
      numbering: () => deriveDocumentNumbering({ rows }),
      onChange(listener: SessionListener) { changed = listener; return () => { changed = () => {}; }; }
    },
    revealBeat(id) { jumps.push(id); return null; }
  });
  h.connect();
  h.receivePeers([{ clientId: 1, name: "Guest", color: "#80BDFB", view: "split", beat: "a", side: "audioText", caret: null }]);
  h.popover.open();
  const top = h.document.querySelector<HTMLButtonElement>(".shared-avatar-jump");
  const listed = h.document.querySelector<HTMLButtonElement>("[data-here-now] button");
  assert.ok(top && listed);
  assert.equal(top.disabled, false);
  assert.equal(listed.disabled, false);
  rows = [];
  changed({ kind: "remote", epoch: 0, generation: 1, changes: changeSet({ rowsRemoved: ["a"] }) });
  for (const button of [top, listed]) {
    assert.equal(button.disabled, true);
    assert.equal(button.title, "Guest · No beat selected");
    button.click();
  }
  assert.deepEqual(jumps, []);
  rows = [{ id: "a" }];
  changed({ kind: "replay", epoch: 0, generation: 2, changes: changeSet({ rowsInserted: ["a"] }) });
  assert.equal(top.disabled, false);
  assert.equal(listed.disabled, false);
});

test("the Shared popover wraps Tab only on phones, keeps focus when a peer leaves and returns it on Escape", t => {
  const h = setup(t);
  h.connect();
  h.receivePeers([{ clientId: 1, name: "Guest", color: "#80BDFB", view: "split", beat: "a", side: "audioText", caret: null }]);
  const trigger = h.el("shared-pill");
  trigger.focus();
  h.popover.open();
  const close = h.button("close");
  const panel = h.el("shared-popover");
  const root = h.el("root");
  assert.equal(h.document.activeElement, close);
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  const key = (key: string, shiftKey = false) => h.document.activeElement?.dispatchEvent(
    new h.window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
  assert.equal(panel.hasAttribute("aria-modal"), false);
  assert.equal(key("Tab", true), true);
  h.button("leave").focus();
  assert.equal(key("Tab"), true);
  close.focus();
  Object.defineProperty(h.window, "innerWidth", { value: 760 });
  h.fire(h.window, "resize");
  assert.equal(panel.getAttribute("aria-modal"), "true");
  assert.equal(root.hasAttribute("inert"), true);
  assert.equal(key("Tab", true), false);
  assert.equal(h.document.activeElement, h.button("leave"));
  assert.equal(key("Tab"), false);
  assert.equal(h.document.activeElement, close);
  h.document.querySelector<HTMLButtonElement>("[data-here-now] button")?.focus();
  h.receivePeers([]);
  assert.equal(h.document.activeElement, close);
  key("Escape");
  assert.equal(h.document.activeElement, trigger);
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.equal(panel.hasAttribute("aria-modal"), false);
  assert.equal(root.hasAttribute("inert"), false);
});
