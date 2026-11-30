import { joinHttp } from "../../../../shared/join-http.ts";
import { passwordRefusal } from "./password-exchange.ts";

async function delay(signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, 2000);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function requestJoinApproval(origin: string, script: string, linkToken: string,
  applicant: { token: string; displayName: string; waiting: () => void }, password: string | null, signal: AbortSignal) {
  const base = "/api/scripts/" + encodeURIComponent(script);
  const send = (path: string, token: string, body?: string) => joinHttp(() => fetch(new URL(base + path, origin), {
    method: body ? "POST" : "GET", body: body ?? null,
    headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json" }) },
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  }));
  const failed = (reason: string) => ({ kind: "failed", reason } as const);
  let outcome = await send("/password-exchange", linkToken, JSON.stringify({
    password, requestToken: applicant.token, displayName: applicant.displayName
  }));
  let polling = false;
  while (!signal.aborted) {
    if (outcome.kind === "temporary") return failed("relay-unreachable");
    if (outcome.kind === "refused") return failed(polling ? "access-removed" : await passwordRefusal(outcome.response));
    const data = await outcome.response.json().catch(() => null) as { status?: unknown } | null;
    if (data?.status === "approved") return { kind: "credential", token: applicant.token } as const;
    if (data?.status === "declined" || data?.status === "expired") return failed(data.status);
    if (data?.status !== "awaiting-approval") return failed("access-removed");
    applicant.waiting();
    try { await delay(signal); }
    catch { break; }
    polling = true;
    outcome = await send("/join-status", applicant.token);
  }
  return failed("cancelled");
}
