import type { SharedHistoryVersion } from "./ports.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";

export function sharedHistoryCard(version: SharedHistoryVersion, bySequence: ReadonlyMap<number | undefined, SharedHistoryVersion>,
  time: (version: SharedHistoryVersion) => string, formatTime: (time: Date) => string, canName: boolean): string {
  const id = escapeHtml(version.id);
  const who = escapeHtml(version.names.join(" · ") || "Editors unnamed");
  const kind = version.kind === "reconnect" ? "Synced after reconnect" : version.kind === "legacy" ? "Older version" : "";
  const marker = version.beforeRestore;
  const target = marker && bySequence.get(marker.targetSequence);
  const targetLabel = marker?.targetName ? "“" + marker.targetName + "”"
    : target ? "the version from " + formatTime(new Date(target.at)) : "an earlier version";
  return '<li class="history-card"><button type="button" class="btn-outline shared-history-version" data-shared-version="' +
    id + '">' + (marker ? '<strong>Before restore</strong><span>' + escapeHtml(
      marker.restoredBy + " restored " + targetLabel
    ) + '</span>' : "") + (version.name ? '<strong>' + escapeHtml(version.name) + '</strong>' : "") +
    '<time datetime="' + new Date(version.at).toISOString() + '">' + time(version) + '</time><span>' + who + '</span>' +
    (version.namedBy ? '<span>Named by ' + escapeHtml(version.namedBy) + '</span>' : "") +
    (kind ? '<span>' + kind + '</span>' : "") + '</button>' +
    (canName && version.sequence !== undefined ? '<button type="button" class="btn-outline is-small" data-shared-history="name" data-cut="' +
      id + '">' + (version.name ? "Rename version" : "Name version") + '</button>' : "") + '</li>';
}

function groups(versions: readonly SharedHistoryVersion[], same: (a: SharedHistoryVersion, b: SharedHistoryVersion) => boolean) {
  const groups: [SharedHistoryVersion, ...SharedHistoryVersion[]][] = [];
  for (const version of versions) {
    const previous = groups.at(-1);
    const last = previous?.at(-1);
    if (previous && last && same(last, version)) previous.push(version);
    else groups.push([version]);
  }
  return groups;
}

function day(at: number): number {
  const date = new Date(at);
  return date.setHours(0, 0, 0, 0);
}

function week(at: number): number {
  const date = new Date(day(at));
  return date.setDate(date.getDate() - (date.getDay() + 6) % 7);
}

export function renderSharedHistoryGroups(versions: readonly SharedHistoryVersion[],
  card: (version: SharedHistoryVersion) => string, time: (version: SharedHistoryVersion) => string): string {
  function list(items: string): string { return '<ol class="history-day-list shared-history-versions">' + items + '</ol>'; }
  function expandableGroup(label: string, items: string, open = false): string {
    return '<li><details' + (open ? ' open data-default-open' : '') + '><summary>' + label + '</summary>' + list(items) + '</details></li>';
  }
  const today = day(Date.now());
  const thisWeek = week(today);
  const label = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });
  const hasName = (version: SharedHistoryVersion) => version.name !== null;
  const [newest, ...older] = versions;
  const markup = groups(older, (a, b) => week(a.at) === week(b.at)).map(weekly => {
    const first = weekly[0];
    const days = groups(weekly, (a, b) => day(a.at) === day(b.at)).map(daily => {
      const date = day(daily[0].at);
      const activities = groups(daily, (a, b) => !a.name && !b.name && a.at - b.at <= 30 * 60 * 1000).map(activity =>
        activity.length === 1 ? card(activity[0]) : expandableGroup(time(activity[0]) + ' · ' + activity.length + ' versions',
          activity.map(card).join(""))).join("");
      return date < today ? expandableGroup(label(date), activities, daily.some(hasName)) : activities;
    }).join("");
    const start = week(first.at);
    return start < thisWeek ? expandableGroup("Week of " + label(start), days, weekly.some(hasName)) : days;
  }).join("");
  return list((newest ? card(newest) : "") + markup);
}
