import type { NativeMembershipRecord } from "./native-replica.d.ts";

export function readNativeMembership(value: unknown): NativeMembershipRecord | null {
  if (typeof value === "string") return value ? { token: value, role: "guest" } : null;
  if (!value || typeof value !== "object") return null;
  const { token, role, accountEditor, guestLinkToken, linkPasswordRequired, editorsCanName, approvalRecovery } = value as Partial<NativeMembershipRecord>;
  if (typeof token !== "string" || !token || (role !== "owner" && role !== "guest" && role !== "viewer")) return null;
  if (guestLinkToken !== undefined && (typeof guestLinkToken !== "string" || !guestLinkToken)) return null;
  if (role === "owner" && linkPasswordRequired !== undefined && typeof linkPasswordRequired !== "boolean") return null;
  if (role === "owner" && editorsCanName !== undefined && typeof editorsCanName !== "boolean") return null;
  return { token, role, ...(guestLinkToken && { guestLinkToken }),
    ...(role === "guest" && accountEditor === true && { accountEditor }),
    ...(role === "guest" && approvalRecovery && typeof approvalRecovery.token === "string" &&
      /^[A-Za-z0-9_-]{43}$/.test(approvalRecovery.token) && typeof approvalRecovery.displayName === "string" && {
      approvalRecovery: { token: approvalRecovery.token, displayName: approvalRecovery.displayName }
    }),
    ...(role === "owner" && linkPasswordRequired !== undefined && { linkPasswordRequired }),
    ...(role === "owner" && editorsCanName !== undefined && { editorsCanName }) };
}
