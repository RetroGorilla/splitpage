import { changeOwnerSharing } from "../../../../shared/link-password.ts";
import type { BrowserOwnerSharing } from "./browser-local-store.ts";

const ID = /^[A-Za-z0-9_-]{1,64}(?![\s\S])/;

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
    return changeOwnerSharing(send, operation, deployment, membership, password);
  };
}
