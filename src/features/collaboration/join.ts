import { cleanAuthorName } from "../../core/document/people.ts";
import { PERSON_COLORS, PERSON_COLOR_NAMES } from "../../core/document/person-colors.ts";
import { JOIN_SCRIPT_COMMAND } from "./actions.ts";
import { mountCollaborationDialog } from "./dialog.ts";
import { LINK_PASSWORD_MAX, validLinkPassword } from "../../../shared/link-password.ts";
import { passwordFailure } from "./password-dialog.ts";
import type { JoinDialogPorts, JoinPreview, JoinRequest } from "./ports.ts";

const RETRY_LINK_CHECK = new Set(["script-too-large-for-connection", "opening-pending"]);
const STORAGE_FULL = "This device is out of storage space — free some space and try again.";
const OLDER_FORMAT = "This shared script uses an older format and cannot be joined. Ask the owner to share it again.";

const MESSAGES: Readonly<Record<string, string>> = {
  "password-exchange-refused": "The relay did not accept the link password request.",
  "account-refused": "Could not verify this relay account. Check your relay account in Settings and try again.",
  "members-only": "This script is for members only. Sign in to an account the owner has added.",
  "request-limit": "This script has too many approval requests. Try again later.",
  "declined": "The owner declined your request to join.",
  "expired": "Your request expired. Open the invitation again to make a new request.",
  "bad-link": "This invitation link is invalid. Check the whole link or ask for a new one.",
  "invitation-revoked": "This invitation link has been reset or revoked. Ask the owner for a new link.",
  "access-removed": "This invitation link has been reset or revoked. Ask the owner for a new link.",
  "script-deleted": "This shared script was deleted.",
  "script-unknown": "This shared script is no longer available.",
  "permission-denied": "This invitation link is invalid. Check the whole link or ask for a new one.",
  "unsupported-version": "This shared script needs a newer version of Splitpage.",
  "older-format": OLDER_FORMAT,
  "relay-unreachable": "Could not reach the relay. Check your connection and try again.",
  "script-too-large-for-connection": "This script is too large to load over this connection.",
  "pictures-stalled": "The picture download stopped. Check your connection and try again.",
  "pictures-unavailable": "Could not download the pictures. Check your connection and available storage.",
  "opening-pending": "The script changed while opening the invitation. Try again.",
  locked: "This shared script is already open in another tab.",
  quota: STORAGE_FULL
};

const NO_ACCOUNT_ACCESS = "Your relay account has no access to this script. Paste an invitation link to join.";
const ACCOUNT_NOTICES: Readonly<Record<string, string>> = {
  "no-account": "",
  "not-member": NO_ACCOUNT_ACCESS,
  "access-removed": NO_ACCOUNT_ACCESS,
  "relay-unreachable": "Could not reach the relay to check your account. Paste an invitation link to join.",
  "account-refused": "Could not verify your relay account. Paste an invitation link to join.",
  "older-format": OLDER_FORMAT,
  "script-deleted": "This shared script was deleted.",
  "script-unknown": "This shared script is no longer available.",
  locked: "This shared script is already open in another tab.",
  quota: STORAGE_FULL
};

export function mountJoinDialog(ports: JoinDialogPorts, request?: Extract<JoinRequest, { kind: "browser" | "account" }>, desktopHandoff?: string) {
  const dialog = mountCollaborationDialog("join-script-modal", `
    <form class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="join-script-title">
      <div class="modal-header"><h2 id="join-script-title">${JOIN_SCRIPT_COMMAND.label}</h2></div>
      <label id="join-script-link-label" class="modal-hint" hidden>Invitation link
        <input id="join-script-link" type="text" autocomplete="off" spellcheck="false">
      </label>
      <label id="join-script-password-label" class="modal-hint" hidden>Link password
        <input id="join-script-password" type="password" maxlength="${LINK_PASSWORD_MAX}" autocomplete="current-password">
      </label>
      <div id="join-script-summary" hidden><h3></h3><p class="modal-hint"></p></div>
      <div id="join-script-identity" hidden>
        <label class="modal-hint">Your name <input type="text" id="join-script-name" autocomplete="off"></label>
        <fieldset class="swatch-group"><legend>Your colour</legend><div class="swatch-row">
          ${PERSON_COLORS.map((colour, index) => `<label class="swatch" style="--swatch:${colour}" title="${PERSON_COLOR_NAMES[index]}">
            <input type="radio" name="join-colour" value="${colour}" aria-label="${PERSON_COLOR_NAMES[index]}"><span class="swatch-dot" aria-hidden="true"></span>
          </label>`).join("")}
        </div></fieldset>
      </div>
      <p class="modal-hint" role="status" id="join-script-status"></p>
      <p class="modal-hint" id="join-script-desktop" hidden><a rel="noreferrer">Open in the desktop app</a></p>
      <div class="modal-footer">
        <button type="button" class="btn" data-dialog-cancel>Cancel</button>
        <div class="modal-footer-actions"><button type="submit" class="btn btn-accent"></button></div>
      </div>
    </form>`);
  const { part, signal, dispose } = dialog;
  const form = part("form") as HTMLFormElement, status = part("[role=status]");
  const cancel = part("[data-dialog-cancel]") as HTMLButtonElement;
  const submit = part("[type=submit]") as HTMLButtonElement;
  const name = part("#join-script-name") as HTMLInputElement;
  const identity = part("#join-script-identity"), summary = part("#join-script-summary");
  const link = part("#join-script-link") as HTMLInputElement, linkLabel = part("#join-script-link-label");
  const password = part("#join-script-password") as HTMLInputElement, passwordLabel = part("#join-script-password-label");
  if (desktopHandoff) {
    (part("#join-script-desktop a") as HTMLAnchorElement).href = desktopHandoff;
    part("#join-script-desktop").hidden = false;
  }
  let invitation = request as JoinRequest | undefined;
  let preview: JoinPreview | undefined;
  let busy = false;
  let approval: { token: string; displayName: string } | undefined;
  let needsApproval = false;

  const setBusy = (value: boolean) => {
    busy = value;
    submit.disabled = value;
    link.disabled = value;
    password.disabled = value;
  };
  const failureText = (reason: string) => MESSAGES[reason] ?? "Could not join the shared script. Try again.";
  const fail = (reason: string) => {
    status.textContent = failureText(reason);
    ports.settled();
  };
  const accountNotice = (reason: string) => ACCOUNT_NOTICES[reason] ?? "Could not join with your relay account. Paste an invitation link to join.";

  function showEmptyJoin(notice: string): void {
    invitation = undefined;
    approval = undefined;
    preview = undefined;
    needsApproval = false;
    setBusy(false);
    link.value = "";
    password.value = "";
    summary.hidden = identity.hidden = passwordLabel.hidden = true;
    status.textContent = notice;
    submit.hidden = false;
    submit.textContent = "Check link";
    linkLabel.hidden = false;
    link.focus();
  }

  function askForPassword(reason: string): void {
    passwordLabel.hidden = false;
    submit.hidden = false;
    submit.textContent = "Check password";
    status.textContent = reason === "password-required" ? "" : passwordFailure(reason);
    password.focus();
  }

  async function check(invite: JoinRequest, value?: string) {
    invitation = invite;
    setBusy(true);
    link.value = "";
    password.value = "";
    linkLabel.hidden = true;
    status.textContent = needsApproval ? "Sending your request…" : invite.kind === "account" ? "Checking your relay account…" : "Loading script…";
    cancel.focus();
    const result = await ports.check(invite, signal, value, approval && {
      ...approval,
      waiting() {
        if (signal.aborted) return;
        status.textContent = "Waiting for the owner to approve this device.";
        passwordLabel.hidden = identity.hidden = true;
        submit.hidden = true;
      }
    });
    if (signal.aborted) return;
    if (result.kind === "focused") { dispose(); return; }
    setBusy(false);
    if (result.kind === "failed" && invite.kind === "account") {
      showEmptyJoin(accountNotice(result.reason));
      return;
    }
    if (result.kind === "failed") {
      if (result.reason === "relay-unreachable") {
        if (value !== undefined) askForPassword(result.reason);
        fail(result.reason);
        submit.hidden = false;
        submit.textContent = "Try again";
        if (value === undefined) submit.focus();
        return;
      }
      if (result.reason === "awaiting-approval") {
        needsApproval = true;
        passwordLabel.hidden = true;
        identity.hidden = false;
        submit.hidden = false;
        name.value = ports.editor() === "Anonymous" ? "" : ports.editor();
        submit.textContent = "Request to join";
        status.textContent = "Enter your name to ask the owner to approve this device.";
        name.focus();
        return;
      }
      if (result.reason === "password-required" || result.reason === "password-changed" || result.reason === "wrong-password" || result.reason === "password-rate-limited"
        || result.reason === "device-limit") {
        askForPassword(result.reason === "password-changed" && value === undefined ? "password-required" : result.reason);
        return;
      }
      if (invite.kind !== "browser") {
        ports.settled();
        showEmptyJoin(failureText(result.reason));
        return;
      }
      passwordLabel.hidden = identity.hidden = true;
      needsApproval = false;
      fail(result.reason);
      const retryable = RETRY_LINK_CHECK.has(result.reason);
      submit.hidden = !retryable;
      if (retryable) submit.textContent = "Try again";
      (retryable ? submit : cancel).focus();
      return;
    }
    preview = result;
    passwordLabel.hidden = true;
    status.textContent = "";
    summary.hidden = false;
    part("#join-script-summary h3").textContent = result.title;
    part("#join-script-summary p").textContent = "role" in result
      ? { owner: "Owner", editor: "Editor", viewer: "Viewer (read-only)" }[result.role]
      : result.beats + (result.beats === 1 ? " beat" : " beats") + " · " +
        result.pictures + (result.pictures === 1 ? " picture" : " pictures");
    identity.hidden = ports.editor() !== "Anonymous";
    if (approval) name.value = approval.displayName;
    const colour = ports.identity.myColor() || PERSON_COLORS[0];
    for (const radio of Array.from(form.querySelectorAll<HTMLInputElement>("input[name=join-colour]"))) radio.checked = radio.value === colour;
    submit.hidden = false;
    submit.textContent = "Join script";
    (identity.hidden ? submit : name).focus();
    if (invite.kind === "account" && identity.hidden) void join(result);
  }

  async function join(ready: JoinPreview) {
    if (!identity.hidden) {
      const chosen = cleanAuthorName(name.value);
      if (!chosen) {
        status.textContent = "Enter your name to join.";
        name.focus();
        return;
      }
      const colour = form.querySelector<HTMLInputElement>("input[name=join-colour]:checked")?.value;
      ports.identity.setCommentAuthor(chosen);
      if (typeof colour === "string") ports.identity.setMyColor(colour);
      identity.hidden = true;
    }
    setBusy(true);
    status.textContent = "Opening shared script…";
    cancel.focus();
    let reason: string | null;
    try {
      reason = await ready.join(signal, pending => {
        if (!signal.aborted) status.textContent = pending ? "Downloading pictures… " + pending + " remaining" : "Opening shared script…";
      });
    } catch { reason = "join-failed"; }
    if (signal.aborted) return;
    if (!reason) {
      ports.settled();
      dispose();
      return;
    }
    setBusy(false);
    if (invitation?.kind === "account") {
      showEmptyJoin(accountNotice(reason));
      return;
    }
    if (reason === "password-changed") {
      preview = undefined;
      summary.hidden = identity.hidden = true;
      askForPassword(reason);
      return;
    }
    fail(reason);
    if (reason === "account-refused") {
      submit.hidden = true;
      cancel.focus();
    } else {
      if (reason === "relay-unreachable") submit.textContent = "Try again";
      submit.focus();
    }
  }

  cancel.onclick = () => { dispose(); ports.settled(); };
  signal.addEventListener("abort", () => { password.value = ""; }, { once: true });
  form.onsubmit = event => {
    event.preventDefault();
    if (busy) return;
    if (preview) void join(preview);
    else if (!passwordLabel.hidden && invitation) {
      if (!validLinkPassword(password.value)) {
        status.textContent = "Enter a link password.";
        password.focus();
      } else void check(invitation, password.value);
    } else if (needsApproval && invitation) {
      const displayName = cleanAuthorName(name.value);
      if (!displayName) {
        status.textContent = "Enter your name to request access.";
        name.focus();
        return;
      }
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      approval ??= { displayName, token: btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
      void check(invitation);
    } else void check(invitation ?? { kind: "paste", link: link.value });
  };
  if (request) {
    submit.hidden = true;
    void check(request);
  } else {
    submit.textContent = "Check link";
    linkLabel.hidden = false;
    link.focus();
  }
  return { signal, dispose };
}
