import type { openNativeSession } from "../../adapters/collab/native/session.ts";
import type { TextSpan } from "../../core/text/edits.ts";

type FollowSession = Pick<ReturnType<typeof openNativeSession>,
  "captureJoinedRange" | "captureTextIdentity" | "commands" | "narrationCaret" | "narrationOffset" | "resolveTextSelection" | "visualCaret" | "visualPoint">;

export function followNativeWords(native: FollowSession, row: string, field: "visualText" | "audioText", from: number, to: number): (() => TextSpan | null) | null {
  const visual = field === "visualText";
  const joined = native.captureJoinedRange(row, visual, from, to);
  if (joined) return () => {
    const at = joined.locate();
    return at && { from: at.start, to: at.end };
  };
  const start = visual ? native.visualCaret(row, from, true) : native.narrationCaret(row, from, true);
  const end = visual ? native.visualCaret(row, to) : native.narrationCaret(row, to);
  if (!start || !end || start.beat !== end.beat) return null;
  const anchored = native.commands.anchorText({ beat: start.beat, cell: visual ? "visual" : "narration" }, start.offset, end.offset);
  if (anchored.kind !== "anchored") return null;
  const { range } = anchored, intact = native.captureTextIdentity(range);
  return intact && (() => {
    if (!intact()) return null;
    if (!visual) {
      const first = native.narrationOffset(row, range), last = range.to ? native.narrationOffset(row, { from: range.to }, -1) : null;
      return first === null || last === null ? null : { from: first, to: last };
    }
    const live = native.resolveTextSelection(range);
    const first = live && native.visualPoint(live.anchor.target.beat, live.anchor.offset);
    const last = live && native.visualPoint(live.head.target.beat, live.head.offset);
    return first?.row === row && last?.row === row ? { from: first.offset, to: last.offset } : null;
  });
}
