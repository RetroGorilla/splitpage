import "../../../src/test/_dom.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountJoinDialog } from "../../../src/features/collaboration/join.ts";
import type { JoinDialogPorts, JoinPreview, JoinRequest } from "../../../src/features/collaboration/ports.ts";

const request = { kind: "account", deployment: "deployment-1", script: "script-1" } as const;

async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function mount(t: test.TestContext, check: JoinDialogPorts["check"], editor = "Writer") {
  const checks: JoinRequest[] = [];
  const dialog = mountJoinDialog({
    editor: () => editor,
    identity: { myColor: () => "", setCommentAuthor() {}, setMyColor() {} },
    check: (invite, ...rest) => { checks.push(invite); return check(invite, ...rest); },
    settled() {}
  }, request);
  t.after(dialog.dispose);
  return checks;
}

function part(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  assert.ok(found, selector);
  return found;
}

function submitButton(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>("#join-script-modal [type=submit]");
  assert.ok(found);
  return found;
}

function linkInput(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>("#join-script-link");
  assert.ok(found);
  return found;
}

function assertEmptyJoin(notice: string) {
  assert.equal(part("#join-script-link-label").hidden, false);
  assert.equal(part("#join-script-summary").hidden, true);
  assert.equal(part("#join-script-identity").hidden, true);
  assert.equal(part("#join-script-password-label").hidden, true);
  const submit = submitButton();
  assert.equal(submit.hidden, false);
  assert.equal(submit.disabled, false);
  assert.equal(submit.textContent, "Check link");
  assert.equal(linkInput().disabled, false);
  assert.equal(part("#join-script-status").textContent, notice);
}

const preview = (join: JoinPreview["join"]): JoinPreview => ({ kind: "ready", title: "Shared script", role: "editor", join });

for (const [reason, notice] of [
  ["script-deleted", "This shared script was deleted."],
  ["access-removed", "Your relay account has no access to this script. Paste an invitation link to join."],
  ["script-unknown", "This shared script is no longer available."],
  ["quota", "This device is out of storage space — free some space and try again."],
  ["older-format", "This shared script uses an older format and cannot be joined. Ask the owner to share it again."],
  ["pictures-stalled", "Could not join with your relay account. Paste an invitation link to join."],
  ["opening-pending", "Could not join with your relay account. Paste an invitation link to join."]
] as const) {
  test(`an account join refused with ${reason} after the exchange returns to the empty Join screen`, async t => {
    let joins = 0;
    mount(t, async () => preview(async () => { joins++; return reason; }));
    await settle();
    assert.equal(joins, 1);
    assertEmptyJoin(notice);
  });
}

test("an account join that rejects returns to the empty Join screen", async t => {
  mount(t, async () => preview(async () => { throw new Error("The exchange channel closed."); }));
  await settle();
  assertEmptyJoin("Could not join with your relay account. Paste an invitation link to join.");
});

test("after an account fallback, a pasted link is checked exactly as on a Join screen opened empty", async t => {
  const checks = mount(t, async invite => ({ kind: "failed", reason: invite.kind === "account" ? "not-member" : "bad-link" }));
  await settle();
  assertEmptyJoin("Your relay account has no access to this script. Paste an invitation link to join.");
  linkInput().value = "invalid";
  submitButton().click();
  await settle();
  assert.deepEqual(checks, [request, { kind: "paste", link: "invalid" }]);
  assertEmptyJoin("This invitation link is invalid. Check the whole link or ask for a new one.");
});

test("a pasted link to a script in an older format is refused before joining", async t => {
  mount(t, async invite => ({ kind: "failed", reason: invite.kind === "account" ? "not-member" : "older-format" }));
  await settle();
  linkInput().value = "link";
  submitButton().click();
  await settle();
  assertEmptyJoin("This shared script uses an older format and cannot be joined. Ask the owner to share it again.");
});

test("an account preview waits for a name before joining when the writer has none", async t => {
  let joins = 0;
  mount(t, async () => preview(async () => { joins++; return null; }), "Anonymous");
  await settle();
  assert.equal(joins, 0);
  assert.equal(part("#join-script-identity").hidden, false);
  assert.equal(submitButton().textContent, "Join script");
});

test("a pasted link join on a full device says that storage is full and can be tried again", async t => {
  mount(t, async invite => invite.kind === "account" ? { kind: "failed", reason: "not-member" } : preview(async () => "quota"));
  await settle();
  linkInput().value = "link";
  submitButton().click();
  await settle();
  submitButton().click();
  await settle();
  assert.equal(part("#join-script-status").textContent, "This device is out of storage space — free some space and try again.");
  assert.equal(submitButton().disabled, false);
});
