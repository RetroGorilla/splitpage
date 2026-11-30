export interface ScriptPermissions {
  readonly editorsCanName: boolean;
  readonly editorsCanRestore: boolean;
}

export type TransferOfferStatus = "pending" | "accepted" | "declined" | "cancelled" | "replaced" | "expired" | "revoked";

export interface TransferParty {
  readonly accountId: string;
  readonly displayName: string;
}

export interface TransferOffer {
  readonly id: string;
  readonly scriptId: string;
  readonly from: TransferParty;
  readonly to: TransferParty;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly status: TransferOfferStatus;
}

export type TransferRefusal =
  | "not-claimed" | "self-transfer" | "unknown-account" | "not-hosting" | "hosting-limit"
  | Exclude<TransferOfferStatus, "pending">;

export function readPermissionsChange(value: unknown): Partial<ScriptPermissions> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (!entries.length || entries.some(([key, flag]) =>
    (key !== "editorsCanName" && key !== "editorsCanRestore") || typeof flag !== "boolean")) return null;
  return value as Partial<ScriptPermissions>;
}
