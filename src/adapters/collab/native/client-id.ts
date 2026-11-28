import { uint32 } from "lib0/random";
import type { Doc } from "yjs";

export const NATIVE_RESTORE_CLIENT_ID_MAX = 1023;

export function useNativeWriterClientId(doc: Doc): void {
  while (doc.clientID <= NATIVE_RESTORE_CLIENT_ID_MAX) doc.clientID = uint32();
}
