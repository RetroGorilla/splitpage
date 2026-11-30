import { isJoinPolicy } from "../../../../shared/collaboration-sharing.ts";
import type { SharingChange, SharingPeople } from "../../../../shared/collaboration-sharing.ts";

export async function sharingPeopleRequest(origin: string, script: string, token: string, signal: AbortSignal,
  change?: SharingChange): Promise<SharingPeople | null> {
  const response = await fetch(new URL("/api/scripts/" + encodeURIComponent(script) + "/sharing-people", origin), {
    method: change ? "PATCH" : "GET",
    headers: { Authorization: "Bearer " + token, ...(change && { "Content-Type": "application/json" }) },
    body: change ? JSON.stringify(change) : null,
    cache: "no-store", credentials: "omit", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)])
  });
  if (!change && (response.status === 404 || !response.headers.get("Content-Type")?.startsWith("application/json"))) return null;
  if (!response.ok) throw new Error("Sharing request refused.");
  const data = await response.json() as Partial<SharingPeople> | null;
  if (!isJoinPolicy(data?.policy) || !Array.isArray(data?.members) || !Array.isArray(data?.requests)) {
    throw new Error("Invalid sharing response.");
  }
  return { policy: data.policy, members: data.members, requests: data.requests };
}
