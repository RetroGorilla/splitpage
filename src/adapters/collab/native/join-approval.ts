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
  const send = (path: string, token: string, body?: string) => fetch(new URL(base + path, origin), {
    method: body ? "POST" : "GET", body: body ?? null,
    headers: { Authorization: "Bearer " + token, ...(body && { "Content-Type": "application/json" }) },
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  });
  const failed = (reason: string) => ({ kind: "failed", reason } as const);
  try {
    let response = await send("/password-exchange", linkToken, JSON.stringify({
      password, requestToken: applicant.token, displayName: applicant.displayName
    }));
    if (response.status === 428) return failed("password-required");
    if (response.status === 401) return failed("wrong-password");
    if (response.status === 403) return failed("access-removed");
    if (response.status === 429) {
      const data = await response.json().catch(() => null) as { reason?: string } | null;
      return failed(data?.reason === "request-limit" ? data.reason : "password-rate-limited");
    }
    while (response.ok) {
      const { status } = await response.json() as { status: string };
      if (status === "approved") return { kind: "credential", token: applicant.token } as const;
      if (status === "declined" || status === "expired") return failed(status);
      if (status !== "awaiting-approval") break;
      applicant.waiting();
      for (;;) {
        await delay(signal);
        const polled = await send("/join-status", applicant.token).catch(() => null);
        if (!polled || polled.status >= 500) continue;
        response = polled;
        break;
      }
    }
  } catch { }
  return failed(signal.aborted ? "cancelled" : "relay-unreachable");
}
