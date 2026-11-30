export type ScriptJoinPolicy = "link" | "approval" | "members";
export type ShareableRole = "editor" | "viewer";

export interface SharingPeople {
  readonly policy: ScriptJoinPolicy;
  readonly members: readonly { accountId: string; displayName: string; level: ShareableRole | "owner" }[];
  readonly requests: readonly { id: string; displayName: string }[];
}

export type SharingChange =
  | readonly ["policy", ScriptJoinPolicy]
  | readonly ["member", accountId: string, level: ShareableRole | null]
  | readonly ["request", id: string, level: ShareableRole | null];

export function isJoinPolicy(value: unknown): value is ScriptJoinPolicy {
  return value === "link" || value === "approval" || value === "members";
}

export function isShareableRole(value: unknown): value is ShareableRole {
  return value === "editor" || value === "viewer";
}

export function isSharingChange(value: unknown): value is SharingChange {
  if (!Array.isArray(value)) return false;
  if (value[0] === "policy") return value.length === 2 && isJoinPolicy(value[1]);
  return value.length === 3 && (value[0] === "member" || value[0] === "request") &&
    typeof value[1] === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value[1]) &&
    (value[2] === null || isShareableRole(value[2]));
}
