export interface SharedMediaLink {
  readonly name: string;
  readonly size?: number;
}

export type SharedMediaOperation = "status" | "open" | "locate" | "folder";

export interface SharedMediaResult {
  readonly outcome: "ok" | "missing" | "cancelled" | "failed" | "no-matches";
  readonly available?: readonly boolean[];
  readonly matched?: number;
}
