import type { ScriptJoinPolicy } from "../shared/collaboration-sharing.ts";

export type ScriptAccessLevel = "owner" | "editor" | "viewer";
export type ScriptCredentialKind = "invitation" | "link" | "device";

export const MEMBERSHIP_GRANT = "membership";

type Principal = {
  readonly level: ScriptAccessLevel; readonly kind: ScriptCredentialKind; readonly accountBound?: boolean;
} | "operator" | "hosting-account";

export interface ScriptSwitches {
  readonly editorsCanName?: boolean;
  readonly editorsCanRestore?: boolean;
  readonly joinPolicy?: ScriptJoinPolicy;
}

export function mayAccessScript(principal: Principal, action: string, switches: ScriptSwitches = {}): boolean {
  if (principal === "operator") return action === "operator:manage" || action === "owner:manage" || action === "sharing:manage";
  if (principal === "hosting-account") return action === "script:create" || action === "script:claim" || action === "script:accept-transfer";
  const { level, kind, accountBound } = principal;
  switch (action) {
    case "connect":
    case "history:read":
    case "pictures:read":
      return level === "owner" || level === "editor" || level === "viewer";
    case "write":
    case "pictures:upload":
    case "link:read":
      return level === "owner" || level === "editor";
    case "history:name":
      return level === "owner" || (level === "editor" && !!switches.editorsCanName);
    case "history:restore":
      return level === "owner" || (level === "editor" && accountBound === true && !!switches.editorsCanRestore);
    case "owner:manage":
    case "sharing:manage":
      return level === "owner";
    case "password:exchange":
      return level === "editor" && kind === "link";
    case "approval:request":
      return switches.joinPolicy === "approval" && level === "editor" && kind === "link";
    default:
      return false;
  }
}

export function joinRefusal(principal: Exclude<Principal, string>, policy: ScriptJoinPolicy, protectedLink: boolean,
  member: boolean, approved: boolean, usesLink: boolean): "access-removed" | "awaiting-approval" | "password-changed" | null {
  if (principal.level === "owner" || member) return null;
  if (policy === "members") return "access-removed";
  if (policy === "approval" && usesLink && !approved) return "awaiting-approval";
  return principal.kind === "link" && protectedLink ? "password-changed" : null;
}
