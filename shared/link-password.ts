import type { ShareScriptCreation } from "./desktop-contract.d.ts";

export const LINK_PASSWORD_MAX = 256;
const SCRIPT_ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;
export const PASSWORD_SHARE_TYPE = "application/vnd.splitpage.password-share";
// why: relays issue 43 characters today and will issue 22 once released apps accept both lengths.
export const SCRIPT_TOKEN = /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/;

export function isScriptToken(value: unknown): value is string {
  return typeof value === "string" && SCRIPT_TOKEN.test(value);
}

export function validLinkPassword(value: unknown): value is string {
  return typeof value === "string" && value.length <= LINK_PASSWORD_MAX && value.trim().length > 0;
}

export function decodeCreation(data: unknown, address: string, deployment: string | null): ShareScriptCreation {
  if (!data || typeof data !== "object" || !deployment || !SCRIPT_ID.test(deployment)) return { kind: "failed" };
  const { scriptId, owner, guest, passwordRequired } = data as {
    scriptId?: unknown; owner?: { token?: unknown }; guest?: { token?: unknown }; passwordRequired?: unknown
  };
  if (typeof scriptId !== "string" || !SCRIPT_ID.test(scriptId)) return { kind: "failed" };
  if (owner === undefined && guest === undefined) return { kind: "already-used" };
  if (!isScriptToken(owner?.token) || !isScriptToken(guest?.token)) return { kind: "failed" };
  return { kind: "created", address, deployment, scriptId, owner: owner.token, guest: guest.token,
    ...(passwordRequired === true && { passwordRequired }) };
}
