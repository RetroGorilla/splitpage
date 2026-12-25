import type { Clock, IdSource } from "../../core/document/ports.ts";

export function makeId(prefix?: string): string {
  return (prefix || "r") + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
}

export function randomHexBytes(n: number): string {
  const bytes = new Uint8Array(n);
  window.crypto.getRandomValues(bytes);
  let hex = "";
  for (const byte of bytes) hex += (byte < 16 ? "0" : "") + byte.toString(16);
  return hex;
}

export function mintDocId(): string {
  return "d" + randomHexBytes(16);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export const randomIds: IdSource = { id: makeId, docId: mintDocId };

export const systemClock: Clock = { nowIso: nowIso };
