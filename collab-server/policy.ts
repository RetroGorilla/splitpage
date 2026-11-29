export type ScriptAccessLevel = "owner" | "editor" | "viewer";
export type ScriptCredentialKind = "invitation" | "link" | "device";

type Principal = { readonly level: ScriptAccessLevel; readonly kind: ScriptCredentialKind } | "operator";

export function mayAccessScript(principal: Principal, action: string, editorsCanName = false): boolean {
  if (principal === "operator") return action === "operator:manage" || action === "owner:manage";
  const { level, kind } = principal;
  switch (action) {
    case "connect":
    case "history:read":
    case "pictures:read":
      return level === "owner" || level === "editor" || level === "viewer";
    case "write":
    case "pictures:upload":
      return level === "owner" || level === "editor";
    case "history:name":
      return level === "owner" || (level === "editor" && editorsCanName);
    case "history:restore":
    case "owner:manage":
      return level === "owner";
    case "password:exchange":
      return level === "editor" && kind === "link";
    default:
      return false;
  }
}
