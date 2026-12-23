import { escapeHtml } from "../../core/document/text-policy.ts";

export const VERSION_UNREADABLE = "That version could not be read right now, so nothing was restored. Try again in a moment.";

export function unreadableListHtml(backend: string | null): string {
  const retry = backend === "memory" ? "Reopen Splitpage to try again." : "Close this panel and open it again to try again.";
  return '<p class="history-empty history-notice">' +
    escapeHtml("Version history could not be read right now, so earlier versions may be missing here. " + retry) + '</p>';
}

export function historyDamageHtml(count: number | undefined) {
  if (!count) return "";
  return '<p class="history-empty history-notice">' + count + ' damaged snapshot' + (count === 1 ? '' : 's') +
    ' could not be listed. Stored history has been kept.</p>';
}
