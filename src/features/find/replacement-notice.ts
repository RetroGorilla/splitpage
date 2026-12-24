import type { NoticePort } from "../../application/effects/ports.ts";

export function showReplacementNotice(notices: Pick<NoticePort, "show">, changed: number, inTags = 0, left = 0, reason = ""): void {
  if (!changed && !left) {
    notices.show(inTags ? "Only found inside tags — change the tag in the script or in Production." : "Nothing to replace.", "warn");
    return;
  }
  const tagNote = inTags ? " · " + inTags + " left inside tag" + (inTags === 1 ? "" : "s") + " — change those in the script or in Production" : "";
  const leftNote = left ? " · " + left + " left unchanged" + (reason ? " — " + reason : "") : "";
  notices.show("Replaced " + changed + " match" + (changed === 1 ? "" : "es") + leftNote + tagNote, changed ? "ok" : "warn");
}
