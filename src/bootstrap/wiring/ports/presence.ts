import { createPresenceState } from "../../../application/collaboration/presence.ts";

let state: ReturnType<typeof createPresenceState> | undefined;

export function sharedPresence() {
  return state ??= createPresenceState({
    now: () => Date.now(),
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => { clearTimeout(timer); };
    }
  });
}
