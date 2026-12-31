import type { TransferOffer, TransferRefusal } from "./collaboration-ownership.ts";

export interface RelayAccountIdentity {
  readonly accountId: string;
  readonly displayName: string;
  readonly deviceId: string;
}

export type RelayAccountOperation =
  | readonly ["discover" | "status" | "sign-out" | "add-device" | "list-devices" | "list-scripts" | "hosting" | "transfer-offers"]
  | readonly ["enrol", code: string, label: string]
  | readonly ["membership" | "leave", scriptId: string]
  | readonly ["remove-device", deviceId: string]
  | readonly ["exchange", scriptId: string, proof?: string]
  | readonly ["claim", scriptId: string, proof: string]
  | readonly ["accept-transfer" | "decline-transfer", offerId: string, accountId: string];

export type RelayAccountReply =
  | ({ readonly kind: "signed-in" } & RelayAccountIdentity)
  | { readonly kind: "signed-out" | "not-member" | "left" | "device-removed" }
  | { readonly kind: "relay"; readonly deployment: string }
  | { readonly kind: "devices"; readonly devices: readonly RelayAccountDevice[] }
  | { readonly kind: "scripts"; readonly accountId: string; readonly scripts: readonly RelayAccountScript[] }
  | { readonly kind: "enrolment"; readonly code: string; readonly expiresAt: number }
  | { readonly kind: "member"; readonly level: "owner" | "editor" | "viewer" }
  | { readonly kind: "credential"; readonly id: string; readonly token: string; readonly level: "owner" | "editor" | "viewer" }
  | { readonly kind: "hosting"; readonly canHost: boolean }
  | { readonly kind: "transfer-offers"; readonly accountId: string; readonly offers: readonly TransferOffer[] }
  | { readonly kind: "transfer-accepted"; readonly scriptId: string; readonly token: string }
  | { readonly kind: "transfer-declined" }
  | { readonly kind: "ownership-refused"; readonly reason: TransferRefusal | "claimed" | "unavailable" }
  | { readonly kind: "failed"; readonly reason: "invalid" | "storage" | "unreachable" | "refused" | "revoked" | "enrolment-limit" };

export interface RelayAccountScript {
  readonly scriptId: string;
  readonly title: string;
  readonly level: "owner" | "editor" | "viewer";
  readonly editedAt: number | null;
}

export interface RelayAccountDevice {
  readonly deviceId: string;
  readonly label: string;
  readonly revokedAt: number | null;
}
