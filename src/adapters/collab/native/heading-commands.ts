import { nativeAvailability, nativeLiveRange, nativeRangeSnapshot } from "./text-commands.ts";
import type { NativeRefusal, NativeTextRange } from "./text-commands.ts";
import { transactPreparedNativeCommand } from "./script.ts";
import type { NativeEditingScript } from "./script.ts";
import { nativeWellFormed } from "./values.ts";

export type NativeHeadingOutcome =
  | { readonly kind: "written" }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: NativeRefusal | "rank" };

const WRITTEN: NativeHeadingOutcome = Object.freeze({ kind: "written" });
const UNCHANGED: NativeHeadingOutcome = Object.freeze({ kind: "unchanged" });

function refused(reason: NativeRefusal | "rank"): NativeHeadingOutcome {
  return Object.freeze({ kind: "refused", reason });
}

export function renameNativeHeading(script: NativeEditingScript, range: NativeTextRange, name: string, beforeWrite?: () => void): NativeHeadingOutcome {
  const unavailable = nativeAvailability(script);
  if (unavailable) return refused(unavailable);
  return transactPreparedNativeCommand(script, () => nativeRangeSnapshot(range), checked => {
    if (!checked || checked.target.cell !== "name") return refused("range");
    if (!nativeWellFormed(name)) return refused("text");
    const live = nativeLiveRange(script, checked);
    if (typeof live === "string") return refused(live);
    if (live.text.toString().slice(live.from, live.until) === name) return UNCHANGED;
    beforeWrite?.();
    if (name.length) live.text.insert(live.from, name, {});
    if (live.until > live.from) live.text.delete(live.from + name.length, live.until - live.from);
    return WRITTEN;
  });
}
