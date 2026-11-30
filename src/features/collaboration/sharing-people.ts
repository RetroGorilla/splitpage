import { escapeHtml } from "../../core/document/text-policy.ts";
import { isSharingChange } from "../../../shared/collaboration-sharing.ts";
import type { ShareableRole, SharingChange, SharingPeople } from "../../../shared/collaboration-sharing.ts";

function roles(label: string, level: ShareableRole = "editor", attributes = "") {
  return '<select aria-label="' + escapeHtml(label) + '" ' + attributes + '>' +
    '<option value="editor"' + (level === "editor" ? " selected" : "") + '>Editor</option>' +
    '<option value="viewer"' + (level === "viewer" ? " selected" : "") + '>Viewer</option></select>';
}

export function mountSharingPeople(host: HTMLElement, request: (change?: SharingChange) => Promise<SharingPeople | null>) {
  host.hidden = true;
  host.innerHTML = `
    <details><summary>Sharing &amp; people</summary>
      <fieldset hidden>
        <label>Join policy <select data-policy>
          <option value="link">Link</option><option value="approval">Approval</option><option value="members">Members only</option>
        </select></label>
        <button type="button" class="btn" data-refresh>Refresh</button>
        <h3>Account members</h3><div data-members></div>
        <input aria-label="Account ID" placeholder="Account ID" maxlength="64" data-account>
        ${roles("New member role", "editor", "data-new-role")}
        <button type="button" class="btn" data-add>Add member</button>
        <h3>Pending requests</h3>
        <p class="modal-hint">Approving a device without an account does not verify the person’s identity.</p>
        <div data-requests></div>
      </fieldset>
      <p class="modal-hint" role="status"></p>
    </details>`;
  function field(selector: string): HTMLElement {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw new Error("Missing sharing control " + selector);
    return element;
  }
  const details = field("details") as HTMLDetailsElement;
  const fields = field("fieldset") as HTMLFieldSetElement;
  const status = field("[role=status]");
  const policy = field("[data-policy]") as HTMLSelectElement;
  const account = field("[data-account]") as HTMLInputElement;
  const newRole = field("[data-new-role]") as HTMLSelectElement;
  const members = field("[data-members]");
  const requests = field("[data-requests]");
  let generation = 0;
  let current: SharingPeople | null = null;

  function render(data: SharingPeople) {
    policy.value = data.policy;
    members.innerHTML = data.members.map(({ accountId, displayName, level }) =>
      '<div data-member="' + escapeHtml(accountId) + '">' + escapeHtml(displayName) + ' ' +
      (level === "owner" ? "Owner" : roles("Role for " + displayName, level) +
        ' <button type="button" class="btn" data-remove>Remove</button>') + '</div>').join("") || "No account members.";
    requests.innerHTML = data.requests.map(({ id, displayName }) =>
      '<div data-request="' + escapeHtml(id) + '">' + escapeHtml(displayName) + ' ' + roles("Approval role for " + displayName) +
      ' <button type="button" class="btn" data-approve>Approve</button>' +
      ' <button type="button" class="btn" data-decline>Decline</button></div>').join("") || "No pending requests.";
    fields.hidden = false;
  }

  async function update(change?: SharingChange) {
    const attempt = ++generation;
    const focused = fields.contains(document.activeElement);
    fields.disabled = true;
    status.textContent = change ? "Saving…" : "Loading…";
    try {
      const result = await request(change);
      if (attempt !== generation) return;
      current = result;
      if (current) {
        render(current);
        status.textContent = change ? "Sharing updated." : "";
        if (change?.[0] === "member" && change[1] === account.value.trim()) account.value = "";
      } else {
        fields.hidden = true;
        status.textContent = "Sharing controls are unavailable on this relay.";
      }
    } catch {
      if (attempt !== generation) return;
      if (current) render(current);
      status.textContent = change?.[0] === "request" ? "Could not decide this request. Refresh to check whether another owner has decided it."
        : change ? "Could not update sharing. Check the account ID or refresh and try again." : "Could not load sharing.";
    } finally {
      if (attempt === generation) {
        fields.disabled = false;
        if (focused && !fields.contains(document.activeElement)) policy.focus();
      }
    }
  }

  function change(value: unknown) {
    if (!fields.disabled && isSharingChange(value)) void update(value);
  }
  host.onchange = event => {
    const select = event.target as HTMLSelectElement;
    if (select === policy) change(["policy", policy.value]);
    else {
      const member = select.closest<HTMLElement>("[data-member]");
      if (member) change(["member", member.dataset.member, select.value]);
    }
  };
  host.onclick = event => {
    const target = (event.target as HTMLElement).closest("button");
    if (!target || fields.disabled) return;
    if (target.hasAttribute("data-refresh")) void update();
    if (target.hasAttribute("data-add")) {
      if (!isSharingChange(["member", account.value.trim(), newRole.value])) {
        status.textContent = "Enter the member’s account ID.";
        account.focus();
      } else change(["member", account.value.trim(), newRole.value]);
    }
    if (target.hasAttribute("data-remove")) change(["member", target.closest<HTMLElement>("[data-member]")?.dataset.member, null]);
    const row = target.closest<HTMLElement>("[data-request]");
    if (row) change(["request", row.dataset.request, target.hasAttribute("data-decline") ? null : row.querySelector("select")?.value]);
  };
  details.ontoggle = () => { if (details.open) void update(); };
  const close = () => {
    generation++;
    current = null;
    details.open = false;
    fields.hidden = true;
    fields.disabled = false;
    account.value = "";
    status.textContent = "";
  };
  return {
    show(visible: boolean) {
      if (!visible && !host.hidden) close();
      host.hidden = !visible;
    },
    close
  };
}
