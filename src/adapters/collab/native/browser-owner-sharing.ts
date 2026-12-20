import { validLinkPassword } from "../../../../shared/link-password.ts";
import type { NativeMembershipRecord } from "../../../../shared/native-replica.d.ts";
import type { BrowserOwnerSharing } from "./browser-local-store.ts";

const ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
const TOKEN = /^[A-Za-z0-9_-]{43}(?![\s\S])/;

async function guestToken(response: Response): Promise<string> {
  const data = await response.json() as { token?: unknown } | null;
  if (typeof data?.token !== "string" || !TOKEN.test(data.token)) throw new Error("Invalid relay invitation.");
  return data.token;
}

export function createBrowserOwnerSharing(request: typeof fetch = (...args) => fetch(...args)): BrowserOwnerSharing {
  return async (operation, name, address, membership, password) => {
    const [deployment, script] = name.split("/");
    const origin = URL.parse(address)?.origin;
    if (!origin || origin !== address || !script || !ID.test(script)) throw new Error("Invalid shared script relay.");
    const path = `/api/scripts/${script}`;
    const send = (method: string, suffix: string, token: string, body?: string) => request(new URL(path + suffix, origin), {
      method, headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json" }) },
      body: body ?? null, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(5000)
    });
    if (membership.role !== "owner") throw new Error("Owner membership required.");
    if (operation === "set-password" || operation === "remove-password") {
      if (operation === "set-password" && !validLinkPassword(password)) throw new Error("Invalid link password.");
      const value = operation === "set-password" ? password : null;
      const response = await send("PUT", "/password", membership.token, JSON.stringify({ password: value }));
      if (response.status !== 204) throw new Error("Could not change link password.");
      return { ...membership, linkPasswordRequired: value !== null };
    }
    if (operation === "allow-naming" || operation === "forbid-naming") {
      const editorsCanName = operation === "allow-naming";
      const response = await send("PUT", "/permissions", membership.token, JSON.stringify({ editorsCanName }));
      if (response.status !== 204) throw new Error("Could not change who can name versions.");
      return { ...membership, editorsCanName };
    }
    if (operation === "reset") {
      const response = await send("POST", "/reset", membership.token);
      if (!response.ok) throw new Error("Could not reset guest invitation.");
      return { ...membership, guestLinkToken: await guestToken(response) };
    }
    if (operation === "stop") {
      if ((await send("DELETE", "", membership.token)).status !== 204) throw new Error("Could not delete shared script.");
      return membership;
    }
    if (operation === "check-link") {
      if (membership.guestLinkToken) {
        const response = await send("HEAD", "/link", membership.guestLinkToken);
        if (response.headers.get("Splitpage-Deployment") !== deployment) throw new Error("Could not check guest invitation.");
        if (response.ok || response.status === 428) {
          // why: not awaited, so a relay that cannot store the link never delays or fails the owner's own check.
          void send("PUT", "/link", membership.token, JSON.stringify({ token: membership.guestLinkToken }))
            .then(reply => reply.body?.cancel()).catch(() => {});
        }
        if (response.status === 428) return { ...membership, linkPasswordRequired: true };
        if (response.ok) return membership.linkPasswordRequired ? { ...membership, linkPasswordRequired: false } : membership;
        if (response.status !== 403) throw new Error("Could not check guest invitation.");
      }
      const kept: { -readonly [K in keyof NativeMembershipRecord]: NativeMembershipRecord[K] } = { ...membership };
      delete kept.guestLinkToken;
      delete kept.linkPasswordRequired;
      const response = await send("GET", "/password", membership.token);
      if (response.status === 404) return kept;
      if (!response.ok) throw new Error("Could not check link password.");
      const status = await response.json() as { required?: unknown } | null;
      if (typeof status?.required !== "boolean") throw new Error("Invalid link password status.");
      return { ...kept, linkPasswordRequired: status.required };
    }
    if (operation === "check-naming") {
      let editorsCanName: boolean | undefined;
      try {
        const response = await send("GET", "/permissions", membership.token);
        const type = response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
        if (response.status === 200 && type === "application/json") {
          const status = await response.json() as { editorsCanName?: unknown } | null;
          if (typeof status?.editorsCanName === "boolean") editorsCanName = status.editorsCanName;
        } else await response.body?.cancel();
      } catch { }
      if (membership.editorsCanName === editorsCanName) return membership;
      const { token, role, guestLinkToken, linkPasswordRequired } = membership;
      return { token, role, ...(guestLinkToken !== undefined && { guestLinkToken }),
        ...(linkPasswordRequired !== undefined && { linkPasswordRequired }), ...(editorsCanName !== undefined && { editorsCanName }) };
    }
    throw new Error("Invalid sharing operation.");
  };
}
