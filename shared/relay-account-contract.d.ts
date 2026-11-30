export interface RelayAccountIdentity {
  readonly accountId: string;
  readonly displayName: string;
  readonly deviceId: string;
}

export type RelayAccountOperation =
  | readonly ["status" | "sign-out" | "add-device"]
  | readonly ["enrol", code: string, label: string]
  | readonly ["exchange", scriptId: string, proof: string];

export type RelayAccountReply =
  | ({ readonly kind: "signed-in" } & RelayAccountIdentity)
  | { readonly kind: "signed-out" }
  | { readonly kind: "enrolment"; readonly code: string; readonly expiresAt: number }
  | { readonly kind: "credential"; readonly id: string; readonly token: string; readonly level: "owner" | "editor" | "viewer" }
  | { readonly kind: "failed"; readonly reason: "invalid" | "storage" | "unreachable" | "refused" };
