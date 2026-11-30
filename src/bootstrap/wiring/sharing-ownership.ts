import type { SharingOwnershipPorts, OwnershipActionResult } from "../../features/collaboration/ports.ts";
import type { TransferOffer } from "../../../shared/collaboration-ownership.ts";
import { retainedSharingControls } from "./retained-shared-script.ts";
import { rememberedAccountScope } from "./share-capability.ts";
import { relayOriginAllowed } from "./relay-address.ts";
import { relayAccountsPort } from "./ports/relay-accounts.ts";
import { documentReader } from "./ports/document.ts";
import { sharedEntry } from "./shared-entry.ts";
import { captureDocumentOpeningLifetime } from "./transition-owners.ts";
import { sharedSession } from "./session-owner.ts";

function rememberedScope() {
  const scope = rememberedAccountScope();
  const origin = scope && URL.parse(scope.address)?.origin;
  return scope && origin && relayOriginAllowed(origin) ? { origin, deployment: scope.deployment } : null;
}

export function sharingOwnershipPorts(): SharingOwnershipPorts {
  const account = relayAccountsPort();
  const unavailable = { reason: "unavailable" } as const;
  const accepted = "accepted" as const;
  return {
    accountScopeAvailable: () => !!rememberedScope() && !!account,
    async read(people) {
      const active = retainedSharingControls()?.ownership;
      const scope = active ?? rememberedScope();
      const claimed = people?.members.some(member => member.level === "owner");
      const owner = active?.owner;
      const title = documentReader.current()?.title ?? "";
      const [offers, hosting, outgoing, editorsCanRestore] = await Promise.all([
        scope && account?.(scope.origin, scope.deployment, ["transfer-offers"]),
        active && owner && claimed === false ? account?.(active.origin, active.deployment, ["hosting"]) : undefined,
        owner?.outgoing().catch(() => undefined),
        owner?.permissions().catch(() => null)
      ]);
      return {
        script: active ? { id: active.script, title } : null,
        owner: owner ? { canClaim: hosting?.kind === "hosting" && hosting.canHost, canOffer: claimed === true && outgoing !== undefined,
          editorsCanRestore: editorsCanRestore ?? null, outgoing: outgoing ?? null } : null,
        incoming: offers?.kind === "transfer-offers" ? offers.offers : null,
        signedOut: offers?.kind === "signed-out"
      };
    },
    async change(action): Promise<OwnershipActionResult> {
      const active = retainedSharingControls()?.ownership;
      const scope = active ?? rememberedScope();
      const [kind, value] = action;
      if (kind === "restore-permission") {
        if (!active?.owner) return unavailable;
        await active.owner.setRestorePermission(value);
        return "permission-updated";
      }
      if (kind === "offer") {
        if (!active?.owner) return unavailable;
        const result = await active.owner.offer(value);
        return "offer" in result ? "offered" : result;
      }
      if (kind === "cancel") {
        if (!active?.owner) return unavailable;
        return await active.owner.cancel() ? "cancelled" : "no-offer";
      }
      if (!account || !scope) return unavailable;
      if (kind === "claim") {
        if (!active?.claimProof) return unavailable;
        const result = await account(scope.origin, scope.deployment, ["claim", active.script, active.claimProof]);
        if (result.kind === "ownership-refused") return { reason: result.reason };
        if (result.kind !== "credential") return unavailable;
        return await active.install(result.token, "owner") === "opened" ? "claimed" : "reopen";
      }
      const offer: TransferOffer = value;
      if (kind === "decline") {
        const result = await account(scope.origin, scope.deployment, ["decline-transfer", offer.id, offer.to.accountId]);
        return result.kind === "transfer-declined" ? "declined" : result.kind === "ownership-refused" ? { reason: result.reason } : unavailable;
      }
      const opening = captureDocumentOpeningLifetime();
      let token: string | undefined;
      if (kind === "accept") {
        const result = await account(scope.origin, scope.deployment, ["accept-transfer", offer.id, offer.to.accountId]);
        if (result.kind === "transfer-accepted" && result.scriptId === offer.scriptId) token = result.token;
        else if (result.kind === "ownership-refused" && result.reason !== "accepted") return { reason: result.reason };
        else if (result.kind !== "ownership-refused") return unavailable;
      }
      if (!token) {
        const identity = await account(scope.origin, scope.deployment, ["status"]);
        if (identity.kind !== "signed-in" || identity.accountId !== offer.to.accountId) return unavailable;
        const result = await account(scope.origin, scope.deployment, ["exchange", offer.scriptId]);
        if (result.kind !== "credential" || result.level !== "owner") return unavailable;
        token = result.token;
      }
      if (active?.script === offer.scriptId) {
        const installed = await active.install(token, "owner");
        return installed === "unavailable" ? accepted : installed;
      }
      if (active || sharedSession() || opening.signal.aborted) return accepted;
      const endpoint = new URL("/", scope.origin);
      endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
      await opening.settled;
      if (opening.signal.aborted || sharedSession()) return accepted;
      const result = await sharedEntry()?.enter({ deployment: scope.deployment, script: offer.scriptId,
        relayUrl: endpoint.href, invitation: { token, accountLevel: "owner" } }, opening.signal);
      return result?.ok ? "opened" : accepted;
    }
  };
}
