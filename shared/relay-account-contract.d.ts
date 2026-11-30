export interface RelayAccountIdentity {
  readonly accountId: string;
  readonly displayName: string;
  readonly deviceId: string;
}

export type RelayAccountOperation =
  | readonly ["discover" | "status" | "sign-out" | "add-device" | "list-devices"]
  | readonly ["enrol", code: string, label: string]
  | readonly ["membership", scriptId: string]
  | readonly ["exchange", scriptId: string, proof?: string];

export type RelayAccountReply =
  | ({ readonly kind: "signed-in" } & RelayAccountIdentity)
  | { readonly kind: "signed-out" | "not-member" }
  | { readonly kind: "relay"; readonly deployment: string }
  | { readonly kind: "devices"; readonly devices: readonly RelayAccountDevice[] }
  | { readonly kind: "enrolment"; readonly code: string; readonly expiresAt: number }
  | { readonly kind: "member"; readonly level: "owner" | "editor" | "viewer" }
  | { readonly kind: "credential"; readonly id: string; readonly token: string; readonly level: "owner" | "editor" | "viewer" }
  | { readonly kind: "failed"; readonly reason: "invalid" | "storage" | "unreachable" | "refused" | "revoked" | "enrolment-limit" };

export interface RelayAccountDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly revokedAt: number | null;
}
