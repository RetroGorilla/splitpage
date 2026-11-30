import { escapeHtml } from "../../core/document/text-policy.ts";
import type { RelayAccountDevice, RelayAccountIdentity, RelayAccountOperation, RelayAccountReply } from "../../../shared/relay-account-contract.d.ts";
import type { RelayAccountSettingsPort } from "./ports.ts";

const CODE = /^ae_[A-Za-z0-9_-]{43}$/;
type Scope = NonNullable<ReturnType<RelayAccountSettingsPort["remembered"]>>;

function pastedLink(value: string) {
  const link = URL.parse(value);
  if (!link || !link.searchParams.has("enrol") || link.username || link.password ||
      (link.protocol !== "https:" && link.protocol !== "http:") || !CODE.test(link.hash.slice(1))) return null;
  return { address: link.origin, code: link.hash.slice(1) };
}

function failure(reply: RelayAccountReply) {
  if (reply.kind !== "failed") return "The relay did not complete the request.";
  return {
    invalid: "Enter a valid relay address and enrolment code or link.",
    storage: "This device could not access its account storage.",
    unreachable: "Could not reach the relay.",
    revoked: "This device’s relay credential was refused or revoked. Enrol this device again.",
    refused: "The relay refused the request. Check the address, sign-in or enrolment code.",
    "enrolment-limit": "This account already has eight active enrolment codes. Try again after one is used or expires."
  }[reply.reason];
}

export function createAccountSettings(port: RelayAccountSettingsPort, render: () => void) {
  let pending = port.takeInitialLink();
  let scope = port.remembered();
  let address = pending?.address ?? scope?.address ?? "";
  let identity: RelayAccountIdentity | null = null;
  let devices: readonly RelayAccountDevice[] = [];
  let issued: string | null = null;
  let message = "";
  let busy = false;
  let open = false;

  async function send(target: Scope, operation: RelayAccountOperation) {
    return port.invoke(target.address, target.deployment, operation);
  }

  async function showStatus(target: Scope, reply: RelayAccountReply) {
    identity = reply.kind === "signed-in" ? reply : null;
    devices = [];
    if (reply.kind === "failed") message = failure(reply);
    if (!identity) return;
    const listed = await send(target, ["list-devices"]);
    if (listed.kind === "devices") devices = listed.devices;
    else {
      if (listed.kind === "failed" && listed.reason === "revoked") identity = null;
      message = failure(listed);
    }
  }

  async function run(action: string, fields?: { address: string; code: string; label: string }) {
    if (busy) return;
    busy = true;
    message = "";
    issued = null;
    render();
    try {
      if (action === "refresh") {
        if (scope && !pending) await showStatus(scope, await send(scope, ["status"]));
      } else if ((action === "enrol" || action === "check") && fields) {
        const parsed = action === "enrol" ? pastedLink(fields.code) ?? (fields.code ? null : pending) : null;
        const code = parsed?.code ?? fields.code;
        address = parsed?.address ?? fields.address;
        if (action === "enrol" && !CODE.test(code)) {
          message = "Enter an enrolment code or paste the enrolment link.";
          return;
        }
        const relay = await port.invoke(address, "", ["discover"]);
        if (relay.kind !== "relay") { message = failure(relay); return; }
        const target = { address, deployment: relay.deployment };
        const reply = await send(target, action === "enrol" ? ["enrol", code, fields.label.trim() || port.deviceLabel] : ["status"]);
        if (reply.kind !== "signed-in" && reply.kind !== "signed-out") { message = failure(reply); return; }
        pending = null;
        scope = target;
        port.remember(target);
        await showStatus(target, reply);
      } else if (scope && action === "sign-out") {
        const reply = await send(scope, ["sign-out"]);
        if (reply.kind === "signed-out") {
          identity = null;
          devices = [];
        } else message = failure(reply);
      } else if (scope && action === "add-device") {
        const reply = await send(scope, ["add-device"]);
        if (reply.kind === "enrolment") { if (open) issued = reply.code; }
        else {
          if (reply.kind === "failed" && reply.reason === "revoked") {
            identity = null;
            devices = [];
          }
          message = failure(reply);
        }
      }
    } catch {
      message = "Could not complete the relay account request.";
    } finally {
      busy = false;
      if (open) render();
    }
  }

  function body() {
    const disabled = busy ? " disabled" : "";
    const pendingAction = busy ? ' aria-disabled="true"' : "";
    const detail = identity ? '<p id="settings-account-name">Signed in as ' + escapeHtml(identity.displayName) + '</p><ul>' +
      devices.map(device => '<li>' + escapeHtml(device.label) + (device.deviceId === identity?.deviceId ? " (this device)" : "") +
        (device.revokedAt === null ? "" : " (revoked)") + '</li>').join("") + '</ul><p class="settings-hint">Account ID ' + escapeHtml(identity.accountId) + '</p>' +
      '<div class="settings-actions"><button id="settings-account-add-device" type="button" class="btn-outline" data-account-action="add-device"' + pendingAction + '>Add a device</button>' +
      '<button id="settings-account-sign-out" type="button" class="btn-outline" data-account-action="sign-out"' + pendingAction + '>Sign out</button></div>' :
      (scope ? '<p>Signed out on this device.</p>' : "");
    const confirmation = pending ? '<p>Confirm enrolment on ' + escapeHtml(pending.address) + '.</p>' : "";
    return '<div class="settings-relay-account"><h4 class="settings-section-title">Relay account</h4>' + detail + confirmation +
      '<form id="settings-account-form" autocomplete="off"><div class="settings-field">' +
      '<label class="settings-label" for="settings-account-address">Relay address</label><input id="settings-account-address" type="text" value="' +
      escapeHtml(address) + '"' + disabled + '></div><div class="settings-field">' +
      '<label class="settings-label" for="settings-account-code">Enrolment link or code</label><input id="settings-account-code" type="password"' + disabled + '></div>' +
      '<div class="settings-field"><label class="settings-label" for="settings-account-label">Device name</label>' +
      '<input id="settings-account-label" type="text" maxlength="80" placeholder="' + escapeHtml(port.deviceLabel) + '"' + disabled + '></div>' +
      '<div class="settings-actions"><button id="settings-account-enrol" type="submit" class="btn-outline"' + pendingAction + '>Enrol this device</button>' +
      '<button id="settings-account-check" type="button" class="btn-outline" data-account-action="check"' + pendingAction + '>Check account</button></div></form>' +
      (issued ? '<p><label for="settings-account-issued">One-time enrolment code</label> ' +
        '<input id="settings-account-issued" readonly value="' + escapeHtml(issued) + '"></p>' : "") +
      '<p class="settings-hint" role="status">' + escapeHtml(busy ? "Contacting the relay…" : message) + '</p></div>';
  }

  return {
    body, run,
    opened() { open = true; void run("refresh"); },
    closed() { open = false; pending = null; issued = null; },
  };
}
