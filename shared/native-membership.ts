import type { NativeMembershipRecord } from "./native-replica.d.ts";

export function readNativeMembership(value: unknown): NativeMembershipRecord | null {
  if (typeof value === "string") return value ? { token: value, role: "guest" } : null;
  if (!value || typeof value !== "object") return null;
  const { token, role, accountEditor, guestLinkToken, linkPasswordRequired, editorsCanName } = value as Partial<NativeMembershipRecord>;
  if (typeof token !== "string" || !token || (role !== "owner" && role !== "guest" && role !== "viewer")) return null;
  if (guestLinkToken !== undefined && (typeof guestLinkToken !== "string" || !guestLinkToken)) return null;
  if (role === "owner" && linkPasswordRequired !== undefined && typeof linkPasswordRequired !== "boolean") return null;
  if (role === "owner" && editorsCanName !== undefined && typeof editorsCanName !== "boolean") return null;
  return { token, role, ...(guestLinkToken && { guestLinkToken }),
    ...(role === "guest" && accountEditor === true && { accountEditor }),
    ...(role === "owner" && linkPasswordRequired !== undefined && { linkPasswordRequired }),
    ...(role === "owner" && editorsCanName !== undefined && { editorsCanName }) };
}
