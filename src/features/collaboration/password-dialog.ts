import { LINK_PASSWORD_MAX, validLinkPassword } from "../../../shared/link-password.ts";
import { mountCollaborationDialog } from "./dialog.ts";

export function passwordFailure(reason: string): string {
  if (reason === "wrong-password") return "The password is incorrect. Try again.";
  if (reason === "password-changed") return "The link password changed. Re-enter it to reconnect.";
  if (reason === "password-rate-limited") return "Too many password attempts. Wait a minute and try again.";
  if (reason === "device-limit") return "Too many guest devices are connected to this script. Wait a moment and try again.";
  if (reason === "access-removed") return "This link has been reset or revoked. Ask the owner for a new link.";
  if (reason === "relay-unreachable") return "Could not reach the relay. Check your connection and try again.";
  if (reason === "declined") return "The owner declined your request to join.";
  if (reason === "expired") return "Your request expired. Open the invitation again to make a new request.";
  if (reason === "request-limit") return "This script has too many approval requests. Try again later.";
  return "Could not save the new access on this device. Check your storage and try again.";
}

export function mountPasswordDialog(options: {
  readonly title: string;
  readonly submit: string;
  readonly save: (password: string, signal: AbortSignal, waiting: () => void) => Promise<string | null>;
  readonly recovery?: { readonly check?: (signal: AbortSignal, waiting: () => void) => Promise<string | null> };
  readonly remove?: () => Promise<string | null>;
}) {
  const dialog = mountCollaborationDialog("link-password-modal", `
    <form class="modal-panel" role="dialog" aria-modal="true" aria-labelledby="link-password-title" tabindex="-1">
      <div class="modal-header"><h2 id="link-password-title">${options.title}</h2></div>
      <label class="modal-hint">Link password
        <input type="password" maxlength="${LINK_PASSWORD_MAX}" autocomplete="${options.recovery ? "current-password" : "new-password"}">
      </label>
      <p class="modal-hint" role="status"></p>
      <div class="modal-footer">
        <button type="button" class="btn" data-dialog-cancel>Cancel</button>
        <div class="modal-footer-actions">
          <button type="button" class="btn" data-remove-password hidden>Remove password</button>
          <button type="submit" class="btn btn-accent">${options.submit}</button>
        </div>
      </div>
    </form>`);
  const { part, signal, dispose } = dialog;
  const field = part("input") as HTMLInputElement;
  const cancel = part("[data-dialog-cancel]") as HTMLButtonElement;
  const remove = part("[data-remove-password]") as HTMLButtonElement;
  const submit = part("[type=submit]") as HTMLButtonElement;
  const form = part("form") as HTMLFormElement;
  const status = part("[role=status]");
  const check = options.recovery?.check;
  const recovering = options.recovery !== undefined;
  let retryCheck = false;
  const waiting = () => {
    if (!signal.aborted) status.textContent = "Waiting for the owner to approve this device.";
  };
  remove.hidden = !options.remove;
  cancel.onclick = dispose;
  signal.addEventListener("abort", () => { field.value = ""; }, { once: true });

  async function run(work: () => Promise<string | null>, checkingLink = false): Promise<void> {
    field.value = "";
    field.disabled = submit.disabled = remove.disabled = true;
    cancel.disabled = !recovering;
    status.textContent = recovering ? "Checking access…" : "Saving password settings…";
    (recovering ? cancel : form).focus();
    const reason = await work().catch(() => "failed");
    if (signal.aborted) return;
    if (reason === null) { dispose(); return; }
    cancel.disabled = false;
    const unavailable = reason === "access-removed";
    const relayUnreachable = checkingLink && reason === "relay-unreachable";
    retryCheck = relayUnreachable || checkingLink && (reason === "declined" || reason === "expired" || reason === "request-limit"
      || reason === "password-save-failed");
    field.disabled = unavailable || retryCheck;
    submit.disabled = unavailable;
    submit.textContent = relayUnreachable ? "Try again" : options.submit;
    remove.disabled = false;
    status.textContent = reason === "password-required" ? "" : recovering ? passwordFailure(reason)
      : "Could not change the link password. Check the relay connection and try again.";
    (unavailable ? cancel : retryCheck ? submit : field).focus();
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (retryCheck && check) {
      void run(() => check(signal, waiting), true);
      return;
    }
    const value = field.value;
    if (!validLinkPassword(value)) {
      status.textContent = "Enter a link password.";
      field.focus();
      return;
    }
    void run(() => options.save(value, signal, waiting));
  };
  remove.onclick = () => { if (options.remove && !remove.disabled) void run(options.remove); };
  if (check) void run(() => check(signal, waiting), true);
  else field.focus();
  return dialog;
}
