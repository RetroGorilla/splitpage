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

const quoted = (name: string) => "“" + (name || "Untitled Script") + "”";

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
  let removeScripts = false;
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

  async function removeDevice(target: Scope, deviceId: string | undefined) {
    const device = devices.find(item => item.deviceId === deviceId);
    if (!device || !port.confirm("Remove " + quoted(device.label) + " from your account? It is signed out, and its access through your account ends. " +
      "Scripts already saved on it stay there. One it opened with an invite link, or shared before it was signed in, can keep working there.")) return;
    const reply = await send(target, ["remove-device", device.deviceId]);
    if (reply.kind === "failed" && reply.reason === "unreachable") { message = failure(reply); return; }
    await showStatus(target, reply.kind === "failed" && reply.reason === "revoked" ? reply : await send(target, ["status"]));
    if (reply.kind === "device-removed") message = ["Removed " + quoted(device.label) + ".", message].join(" ").trim();
    else if (!identity) message ||= "This device is signed out, so " + quoted(device.label) + " was not removed.";
    else if (!message) {
      const still = devices.some(item => item.deviceId === device.deviceId && item.revokedAt === null);
      message = still ? "Could not remove " + quoted(device.label) + ". Try again." : quoted(device.label) + " was already removed.";
    }
  }

  async function clearDownloads(target: Scope): Promise<boolean> {
    const found = await port.downloads(target);
    if (found.kind === "signed-out") {
      identity = null;
      devices = [];
      message = "This device is no longer signed in to the account, so its scripts were not removed. Sign in again to remove them.";
      return false;
    }
    if (!open || !removeScripts) {
      message = "Signing out stopped because Settings was closed or removing scripts was turned off. Nothing was removed and you are still signed in.";
      return false;
    }
    if (found.kind !== "ready") {
      message = found.kind === "open"
        ? quoted(found.title) + " is open on this device. Close it or open another script in its place, then sign out again."
        : "Could not check which scripts are in your account, so nothing was removed and you are still signed in. " +
          "Try again, or turn off removing scripts to sign out now.";
      return false;
    }
    if (found.unsent.length && !port.confirm("Some changes to " + found.unsent.map(quoted).join(", ") +
      " may be only on this device, and would be lost. Remove your account’s scripts from this device and sign out?")) return false;
    const kept = await found.remove();
    if (kept.length) message = "Could not remove " + kept.map(quoted).join(", ") + " from this device, so you are still signed in. Any others were removed. Try again.";
    return !kept.length;
  }

  async function run(action: string, fields?: { address: string; code: string; label: string; device?: string | undefined }) {
    if (busy) return;
    if (action === "copy-link") {
      if (!issued) return;
      message = await port.copy(issued) ? "Link copied." : "Could not copy the link. Select it and copy it yourself.";
      if (open) render();
      return;
    }
    busy = true;
    message = "";
    issued = null;
    let signedOut = false;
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
      } else if (scope && action === "remove-device") {
        await removeDevice(scope, fields?.device);
      } else if (scope && action === "sign-out") {
        const removing = removeScripts;
        if (removing && !await clearDownloads(scope)) return;
        const reply = await send(scope, ["sign-out"]);
        if (reply.kind === "signed-out") {
          signedOut = true;
          identity = null;
          devices = [];
          removeScripts = false;
          if (removing) message = "Your account’s scripts are no longer on this device.";
        } else message = (removing ? "Your account’s scripts are no longer on this device, but you are still signed in. " : "") + failure(reply);
      } else if (scope && action === "add-device") {
        const reply = await send(scope, ["add-device"]);
        if (reply.kind === "enrolment") { if (open) issued = (URL.parse(scope.address)?.origin ?? scope.address) + "/?enrol#" + reply.code; }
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
      else if (action === "sign-out" && message) port.tell(message, signedOut ? "ok" : "warn");
    }
  }

  function body() {
    const disabled = busy ? " disabled" : "";
    const pendingAction = busy ? ' aria-disabled="true"' : "";
    const status = '<p class="settings-hint" role="status">' + escapeHtml(busy ? "Contacting the relay…" : message) + '</p>';
    const detail = identity ? '<p id="settings-account-name">Signed in as ' + escapeHtml(identity.displayName) + '</p><ul>' +
      devices.filter(device => device.revokedAt === null).map(device => '<li><span>' + escapeHtml(device.label) +
        (device.deviceId === identity?.deviceId ? ' (this device)</span>' : '</span><button id="settings-account-remove-' + escapeHtml(device.deviceId) +
          '" type="button" class="btn-outline is-small" data-account-action="remove-device" data-device="' + escapeHtml(device.deviceId) +
          '" aria-label="Remove ' + escapeHtml(device.label) + '"' + pendingAction + '>Remove</button>') + '</li>').join("") + '</ul><p class="settings-hint">Account ID ' + escapeHtml(identity.accountId) + '</p>' +
      '<div class="settings-actions"><button id="settings-account-add-device" type="button" class="btn-outline" data-account-action="add-device"' + pendingAction + '>Add a device</button></div>' +
      (issued ? '<div class="settings-field"><label class="settings-label" for="settings-account-issued">Link for the other device</label>' +
        '<span class="settings-inline-control"><input id="settings-account-issued" type="text" readonly aria-describedby="settings-account-issued-hint" value="' + escapeHtml(issued) + '">' +
        '<button id="settings-account-copy" type="button" class="btn-outline is-small" data-account-action="copy-link">Copy link</button></span></div>' +
        '<p class="settings-hint" id="settings-account-issued-hint">Open it in a browser on the other device, or paste it here in Settings in its desktop app. ' +
        'It works once, for 10 minutes. Anyone who has it can sign in to your account.</p>' : "") +
      '<label class="settings-switch"><span class="settings-switch-text"><span class="settings-switch-label">Remove scripts when signing out</span>' +
      '<span class="settings-hint">Deletes this device’s copies of the scripts in your account. They stay in your account.</span></span>' +
      '<input type="checkbox" id="settings-account-remove-scripts"' + (removeScripts ? " checked" : "") + '>' +
      '<span class="settings-switch-track" aria-hidden="true"><span class="settings-switch-thumb"></span></span></label>' +
      '<div class="settings-actions"><button id="settings-account-sign-out" type="button" class="btn-outline" data-account-action="sign-out"' + pendingAction + '>Sign out</button></div>' + status :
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
      '<button id="settings-account-check" type="button" class="btn-outline" data-account-action="check"' + pendingAction + '>Check account</button></div></form>' + (identity ? "" : status) + '</div>';
  }

  return {
    body, run,
    removeScripts(on: boolean) { removeScripts = on; },
    opened() { open = true; void run("refresh"); },
    closed() { open = false; pending = null; issued = null; removeScripts = false; },
  };
}
