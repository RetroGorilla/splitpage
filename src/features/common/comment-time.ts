import { formatClock, formatDateClock } from "../../../shared/clock.ts";

export function formatTimestamp(iso: unknown, clock?: string) {
  try {
    const d = new Date(iso as string);
    if (isNaN(d.getTime())) return "";
    const sameDay = d.toDateString() === new Date().toDateString();
    return sameDay ? formatClock(d, clock) : formatDateClock(d, null, clock);
  } catch (e) { return ""; }
}

const HOUR_MS = 3600000;

export function formatEditAge(iso: unknown, clock?: string, now = Date.now()) {
  try {
    const d = new Date(iso as string);
    if (isNaN(d.getTime())) return "";
    if (d.toDateString() === new Date(now).toDateString()) return formatClock(d, clock);
    const hours = Math.max(1, Math.floor((now - d.getTime()) / HOUR_MS));
    if (hours < 24) return hours + (hours === 1 ? " hr" : " hrs");
    const days = Math.floor(hours / 24);
    return days + (days === 1 ? " day" : " days");
  } catch (e) { return ""; }
}
