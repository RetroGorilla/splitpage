export const LINK_PASSWORD_MAX = 256;
export const PASSWORD_SHARE_TYPE = "application/vnd.splitpage.password-share";
// why: relays issue 43 characters today and will issue 22 once released apps accept both lengths.
export const SCRIPT_TOKEN = /^(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})$/;

export function isScriptToken(value: unknown): value is string {
  return typeof value === "string" && SCRIPT_TOKEN.test(value);
}

export function validLinkPassword(value: unknown): value is string {
  return typeof value === "string" && value.length <= LINK_PASSWORD_MAX && value.trim().length > 0;
}
