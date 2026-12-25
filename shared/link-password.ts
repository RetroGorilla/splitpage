import type { ShareScriptCreation } from "./desktop-contract.d.ts";
import type { NativeMembershipRecord } from "./native-replica.d.ts";

export const LINK_PASSWORD_MAX = 256;
export const PASSWORD_SHARE_TYPE = "application/vnd.splitpage.password-share";
// why: relays issue 43 characters today and will issue 22 once released apps accept both lengths.
export const SCRIPT_TOKEN = /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/;
const SCRIPT_ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;

export function isScriptToken(value: unknown): value is string {
  return typeof value === "string" && SCRIPT_TOKEN.test(value);
}

export function validLinkPassword(value: unknown): value is string {
  return typeof value === "string" && value.length <= LINK_PASSWORD_MAX && value.trim().length > 0;
}

export function decodeCreation(data: unknown, address: string, deployment: string): ShareScriptCreation {
  if (!data || typeof data !== "object") return { kind: "failed" };
  const { scriptId, owner, guest, passwordRequired } = data as {
    scriptId?: unknown; owner?: { token?: unknown }; guest?: { token?: unknown }; passwordRequired?: unknown
  };
  if (typeof scriptId !== "string" || !SCRIPT_ID.test(scriptId)) return { kind: "failed" };
  if (owner === undefined && guest === undefined) return { kind: "already-used" };
  if (!isScriptToken(owner?.token) || !isScriptToken(guest?.token)) return { kind: "failed" };
  return { kind: "created", address, deployment, scriptId, owner: owner.token, guest: guest.token,
    ...(passwordRequired === true && { passwordRequired }) };
}

export async function invitationToken(response: Response): Promise<string> {
  const data = await response.json() as { token?: unknown } | null;
  if (!isScriptToken(data?.token)) throw new Error("Invalid relay invitation.");
  return data.token;
}

export async function changeOwnerSharing(
  send: (method: string, suffix: string, token: string, body?: string) => Promise<Response>,
  operation: string, deployment: string | undefined, membership: NativeMembershipRecord, password?: string
): Promise<NativeMembershipRecord> {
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
    return { ...membership, guestLinkToken: await invitationToken(response) };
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
      // why: a v9 relay answers this route with 200 text/plain, so only a JSON boolean means support.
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
}
