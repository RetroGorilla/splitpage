import type { TransferOffer } from "../../../../shared/collaboration-ownership.ts";
import { readOwnershipRefusal, readTransferOffer } from "../../../../shared/relay-account.ts";

export function ownerOwnershipHttp(origin: string, script: string, token: string, lifetime: AbortSignal,
  request: typeof fetch = (...args) => fetch(...args)) {
  function send(route: string, method = "GET", body?: object) {
    return request(new URL(`/api/scripts/${encodeURIComponent(script)}/${route}`, origin), {
      method, headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
      body: body ? JSON.stringify(body) : null, credentials: "omit", redirect: "error", cache: "no-store",
      referrerPolicy: "no-referrer", signal: AbortSignal.any([lifetime, AbortSignal.timeout(5000)])
    });
  }

  async function offerFrom(response: Response): Promise<TransferOffer | null> {
    const data = await response.json() as { offer?: unknown } | null;
    if (data?.offer === null) return null;
    const offer = readTransferOffer(data?.offer);
    if (offer?.scriptId !== script) throw new Error("Invalid ownership offer.");
    return offer;
  }

  return {
    async permissions() {
      const response = await send("permissions");
      if (response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("application/json")) {
        await response.body?.cancel();
        return null;
      }
      const data = await response.json() as { editorsCanRestore?: unknown } | null;
      return typeof data?.editorsCanRestore === "boolean" ? data.editorsCanRestore : null;
    },
    async setRestorePermission(editorsCanRestore: boolean) {
      const response = await send("permissions", "PUT", { editorsCanRestore });
      if (response.status !== 204) {
        await response.body?.cancel();
        throw new Error("Could not change who can restore versions.");
      }
    },
    async outgoing() {
      const response = await send("transfer-offer");
      if (response.status !== 200 || !response.headers.get("Content-Type")?.startsWith("application/json")) {
        await response.body?.cancel();
        return undefined;
      }
      return offerFrom(response);
    },
    async offer(accountId: string) {
      const response = await send("transfer-offer", "PUT", { accountId });
      if (response.status === 409) return { reason: readOwnershipRefusal(await response.json().catch(() => null)) };
      if (response.status !== 201) {
        await response.body?.cancel();
        throw new Error("Could not offer ownership.");
      }
      const offer = await offerFrom(response);
      if (!offer) throw new Error("Invalid ownership offer.");
      return { offer };
    },
    async cancel() {
      const response = await send("transfer-offer", "DELETE");
      if (response.status === 404) return false;
      if (response.status === 204) return true;
      await response.body?.cancel();
      throw new Error("Could not cancel the ownership offer.");
    }
  };
}
