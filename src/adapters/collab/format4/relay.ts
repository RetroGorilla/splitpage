import { readInvitationSeed } from "../native/invitation-snapshot.ts";
import { nativeStoreSession } from "../native/local-store.ts";
import { openEditingRelay } from "../native/relay.ts";
import type { NativeRelayOptions } from "../native/relay.ts";
import { openFormat4LiveSession } from "./live-session.ts";
import { returningNativeCopyToFormat4 } from "./upgrade.ts";

type Live = ReturnType<typeof openFormat4LiveSession>;
type Options = NativeRelayOptions<Live>;

export function openFormat4Relay(session: Live, options: Options) {
  const replica = nativeStoreSession(session);
  if (replica && options.reopen !== replica.reopen) throw new Error("A store-backed relay requires its store's reopen function.");
  return openEditingRelay<Live>(session, options, openFormat4LiveSession, replica);
}

export async function joinFormat4Relay(options: Options, device?: Uint8Array, signal?: AbortSignal) {
  const { url, name, token, sessionOptions } = options;
  const seed = await readInvitationSeed(url, name, token, signal);
  if (device) {
    const result = returningNativeCopyToFormat4(seed.state, device);
    if (result.kind === "invalid") return { kind: "invalid", original: Uint8Array.from(device) } as const;
    if (result.kind === "recovery") {
      let saved: boolean;
      try { saved = await options.saveJoinRecovery?.(result.file) === true; }
      catch { saved = false; }
      return { ...result, saved } as const;
    }
  }
  signal?.throwIfAborted();
  const session = openFormat4LiveSession({ kind: "stored-script", state: seed.state }, sessionOptions);
  try {
    if (!session.isStoredScript()) throw new Error("Invalid Format 4 invitation");
    const relay = openFormat4Relay(session, { ...options, readOnly: !!(options.readOnly || seed.readOnly) });
    return { kind: device ? "covered" : "joined", relay } as const;
  } catch (error) {
    session.close();
    throw error;
  }
}
