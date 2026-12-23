import { joinHttp } from "../../../../shared/join-http.ts";
import { isScriptToken } from "../../../../shared/link-password.ts";

type PasswordExchange =
  | { readonly kind: "credential"; readonly token: string }
  | { readonly kind: "failed"; readonly reason: string };

type PasswordRecoveryCheck =
  | { readonly kind: "eligible"; readonly passwordRequired: boolean }
  | { readonly kind: "approval" | "denied" | "retryable" };

export async function checkLinkPasswordRecovery(origin: string, script: string, linkToken: string,
  signal: AbortSignal): Promise<PasswordRecoveryCheck> {
  const result = await exchangeLinkPassword(origin, script, linkToken, null, signal);
  if (result.kind === "credential") {
    return result.token === linkToken ? { kind: "eligible", passwordRequired: false } : { kind: "retryable" };
  }
  if (result.reason === "password-required") return { kind: "eligible", passwordRequired: true };
  if (result.reason === "awaiting-approval") return { kind: "approval" };
  return { kind: result.reason === "access-removed" ? "denied" : "retryable" };
}

export async function passwordRefusal(response: Response): Promise<string> {
  if (response.status === 428) return "password-required";
  if (response.status === 401) return "wrong-password";
  if (response.status === 409 || response.status === 429) {
    const data = await response.json().catch(() => null) as { reason?: unknown } | null;
    if (response.status === 409) return data?.reason === "awaiting-approval" ? data.reason : "password-changed";
    if (data?.reason === "device-limit" || data?.reason === "request-limit") return data.reason;
    return "password-rate-limited";
  }
  return response.status === 403 || response.status === 404 ? "access-removed" : "password-exchange-refused";
}

export async function exchangeLinkPassword(origin: string, script: string, linkToken: string, password: string | null,
  signal: AbortSignal): Promise<PasswordExchange> {
  const result = await joinHttp(() => fetch(new URL("/api/scripts/" + encodeURIComponent(script) + "/password-exchange", origin), {
    method: "POST",
    headers: { Authorization: "Bearer " + linkToken, "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  }));
  if (signal.aborted) return { kind: "failed", reason: "cancelled" };
  if (result.kind === "temporary") return { kind: "failed", reason: "relay-unreachable" };
  if (result.kind === "refused") {
    const reason = password === null && result.response.status === 429 ? "relay-unreachable" : await passwordRefusal(result.response);
    return { kind: "failed", reason };
  }
  const data = await result.response.json().catch(() => null) as { token?: unknown } | null;
  if (isScriptToken(data?.token)) {
    return { kind: "credential", token: data.token };
  }
  return { kind: "failed", reason: "password-exchange-refused" };
}
