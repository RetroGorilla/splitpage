import { escapeHtml } from "../../core/document/text-policy.ts";
import type { TransferOffer, TransferOfferStatus } from "../../../shared/collaboration-ownership.ts";
import type { OwnershipAction, OwnershipActionResult, SharingOwnershipView } from "./ports.ts";

const outcomes: Record<Exclude<TransferOfferStatus, "pending">, string> = {
  accepted: "This offer was accepted.",
  declined: "This offer was declined.",
  cancelled: "The owner cancelled this offer.",
  replaced: "The owner made a different offer.",
  expired: "This offer expired. Ask the owner to send a new one.",
  revoked: "This offer is no longer available."
};

export function ownershipMessage(result: OwnershipActionResult): string {
  if (typeof result === "object") {
    const { reason } = result;
    switch (reason) {
      case "not-hosting": return "Your account can’t host shared scripts. Ask the relay operator to allow it.";
      case "hosting-limit": return "Your account has reached its limit of shared scripts.";
      case "not-claimed": return "Claim ownership before making an offer.";
      case "self-transfer": return "Enter someone else’s account ID.";
      case "unknown-account": return "No account has that ID. Check it and try again.";
      case "claimed": return "This script already belongs to an account.";
      case "unavailable": return "Could not update ownership. Refresh and try again.";
      default: return outcomes[reason];
    }
  }
  switch (result) {
    case "claimed": return "This script now belongs to your account.";
    case "offered": return "Ownership offered.";
    case "cancelled": return "Ownership offer cancelled.";
    case "no-offer": return "There is no pending offer to cancel.";
    case "declined": return "Ownership offer declined.";
    case "opened": return "You now own this script.";
    case "reopen": return "You now own this script. Reopen it to use owner controls.";
    case "accepted": return "You accepted ownership. Open the script from this offer when you’re ready.";
    case "permission-updated": return "Sharing updated.";
  }
}

export function mountOwnership(host: HTMLElement, submit: (action: OwnershipAction) => void, invalidAccount: () => void,
  confirm: (message: string) => boolean) {
  host.innerHTML = `
    <button type="button" class="mi mi-switch" role="switch" aria-checked="false" data-restore-permission hidden><span class="mi-text">Editors can restore versions</span><span class="mi-switch-track" aria-hidden="true"><span class="mi-switch-thumb"></span></span></button>
    <section data-ownership-owner hidden>
      <h3>Ownership</h3>
      <button type="button" class="btn" data-ownership-claim hidden>Claim ownership</button>
      <div data-ownership-outgoing></div>
      <div data-ownership-offer hidden>
        <p class="modal-hint">The other person has 7 days to accept. You’ll stay on as an Editor.</p>
        <input aria-label="Recipient’s account ID" placeholder="Account ID" maxlength="64" data-ownership-account>
        <button type="button" class="btn" data-ownership-send>Offer ownership</button>
      </div>
    </section>
    <section data-ownership-incoming hidden>
      <h3>Ownership offers for you</h3><div data-ownership-offers></div>
    </section>`;
  function control(selector: string): HTMLElement {
    const element = host.querySelector<HTMLElement>(selector);
    if (!element) throw new Error("Missing ownership control " + selector);
    return element;
  }
  const restore = control("[data-restore-permission]");
  const owner = control("[data-ownership-owner]");
  const claim = control("[data-ownership-claim]");
  const outgoing = control("[data-ownership-outgoing]");
  const send = control("[data-ownership-offer]");
  const account = control("[data-ownership-account]") as HTMLInputElement;
  const incoming = control("[data-ownership-incoming]");
  const offers = control("[data-ownership-offers]");
  let current: SharingOwnershipView | null = null;

  function description(offer: TransferOffer) {
    const title = current?.script?.id === offer.scriptId && current.script.title;
    const script = title ? `${title} (${offer.scriptId})` : `Script ID ${offer.scriptId}`;
    const from = `${offer.from.displayName} (${offer.from.accountId})`;
    const to = `${offer.to.displayName} (${offer.to.accountId})`;
    const message = offer.status === "pending"
      ? `Accept by ${new Date(offer.expiresAt).toLocaleDateString()}.`
      : outcomes[offer.status];
    return `<p><strong>${escapeHtml(script)}</strong><br>${escapeHtml(`From ${from} to ${to}`)}<br>${escapeHtml(message)}</p>`;
  }

  host.onclick = event => {
    const button = (event.target as HTMLElement).closest("button");
    if (!button || !current) return;
    const allowRestore = current.owner?.editorsCanRestore;
    if (button === restore && typeof allowRestore === "boolean") submit(["restore-permission", !allowRestore]);
    if (button === claim) submit(["claim"]);
    if (button.hasAttribute("data-ownership-send")) {
      const id = account.value.trim();
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        invalidAccount();
        account.focus();
      } else if (current.owner?.outgoing?.status !== "pending" || confirm("Replace the pending ownership offer?")) {
        submit(["offer", id]);
      }
    }
    if (button.hasAttribute("data-ownership-cancel")) submit(["cancel"]);
    const decision = button.dataset.ownershipDecision;
    if (decision === "accept" || decision === "decline" || decision === "open") {
      const offer = current.incoming?.find(entry => entry.id === button.closest<HTMLElement>("[data-ownership-entry]")?.dataset.ownershipEntry);
      if (offer) submit([decision, offer]);
    }
  };

  return {
    render(data: SharingOwnershipView | null) {
      current = data;
      const management = data?.owner;
      const canRestore = management?.editorsCanRestore;
      restore.hidden = canRestore === null || canRestore === undefined;
      restore.setAttribute("aria-checked", String(canRestore === true));
      owner.hidden = !management || (!management.canClaim && !management.canOffer && !management.outgoing);
      claim.hidden = !management?.canClaim;
      send.hidden = !management?.canOffer;
      const offer = management?.outgoing;
      outgoing.innerHTML = offer ? description(offer) + (offer.status === "pending"
        ? '<button type="button" class="btn" data-ownership-cancel>Cancel offer</button>' : "") : "";
      incoming.hidden = !data?.incoming;
      offers.innerHTML = data?.incoming?.map(offer => {
        const buttons = offer.status === "pending"
          ? '<div class="sharing-actions"><button type="button" class="btn" data-ownership-decision="accept">Accept ownership</button>' +
            '<button type="button" class="btn" data-ownership-decision="decline">Decline</button></div>'
          : offer.status === "accepted" && !(data.owner && data.script?.id === offer.scriptId)
            ? '<button type="button" class="btn" data-ownership-decision="open">Open script</button>' : "";
        return `<div data-ownership-entry="${escapeHtml(offer.id)}">${description(offer)}${buttons}</div>`;
      }).join("") || "No ownership offers.";
      host.hidden = restore.hidden && owner.hidden && incoming.hidden;
    },
    clearAccount() { account.value = ""; }
  };
}
