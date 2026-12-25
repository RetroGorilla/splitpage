import { nativeStoreSession } from "../native/local-store.ts";
import { openEditingRelay } from "../native/relay.ts";
import type { NativeRelayOptions } from "../native/relay.ts";
import { openFormat4LiveSession } from "./live-session.ts";

type Live = ReturnType<typeof openFormat4LiveSession>;
type Options = NativeRelayOptions<Live>;

export function openFormat4Relay(session: Live, options: Options) {
  const replica = nativeStoreSession(session);
  if (replica && options.reopen !== replica.reopen) throw new Error("A store-backed relay requires its store's reopen function.");
  return openEditingRelay<Live>(session, options, openFormat4LiveSession, replica);
}
