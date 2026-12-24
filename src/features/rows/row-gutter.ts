import { escapeHtml } from "../../core/document/text-policy.ts";
import { ROW_STATUSES, rowStatus } from "../../core/production/looks.ts";
import { formatTimestampAbsolute } from "../../../shared/clock.ts";
import { formatEditAge } from "../common/comment-time.ts";
import { setTextIfChanged } from "./row-times.ts";

type Look = NonNullable<ReturnType<typeof rowStatus>>;

export interface GutterParts {
  readonly st: Look;
  readonly num: string;
  readonly short: string;
  readonly meta: string;
  readonly colour: string;
  readonly stampExpires: number;
}

interface GutterRow {
  readonly [key: string]: unknown;
}

const STATUS_CHECK_SVG =
  '<svg class="status-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function rowMetaHtml(row: GutterRow, colour: string, clock: Parameters<typeof formatEditAge>[1], now: number): string {
  if (!row["updatedBy"]) return "";
  const when = formatTimestampAbsolute(row["updatedAt"], clock);
  return '<div class="row-meta" title="' + escapeHtml("Edited by " + String(row["updatedBy"]) + (when ? " on " + when : "")) + '">' +
    '<span class="row-meta-who"><span class="person-dot" style="--person:' + colour +
    '" aria-hidden="true"></span>' + escapeHtml(formatEditAge(row["updatedAt"], clock, now)) + '</span></div>';
}

function stampExpires(row: GutterRow, now: number): number {
  if (!row["updatedBy"]) return Infinity;
  const edited = row["updatedAt"];
  // why: a damaged file can hold an object here that no date can be read from, and reading it throws
  const stamp = new Date(typeof edited === "object" ? NaN : edited as string), at = stamp.getTime();
  if (!Number.isFinite(at)) return Infinity;
  if (stamp.toDateString() === new Date(now).toDateString()) return stamp.setHours(24, 0, 0, 0);
  if (at > now) return stamp.setHours(0, 0, 0, 0);
  const hour = 3600000, hours = Math.max(1, Math.floor((now - at) / hour));
  return at + (hours < 24 ? hours + 1 : (Math.floor(hours / 24) + 1) * 24) * hour;
}

export function beatGutterNumber(beat: { readonly full: string; readonly number: number | string; readonly scene: { readonly letter: string } } | undefined) {
  return { num: beat?.full ?? "", short: beat ? beat.scene.letter + beat.number : "" };
}

export function gutterParts(row: GutterRow,
  beat: Parameters<typeof beatGutterNumber>[0],
  colour: string, clock: Parameters<typeof formatEditAge>[1]): GutterParts {
  const st = (rowStatus(row["status"] as Parameters<typeof rowStatus>[0]) || ROW_STATUSES[0]) as Look;
  const now = row["updatedBy"] ? Date.now() : 0;
  return { st, ...beatGutterNumber(beat), colour, meta: rowMetaHtml(row, colour, clock, now), stampExpires: stampExpires(row, now) };
}

export function planBeatLabels(gutter: Element | null, { short, num, st }: GutterParts, peer: boolean): (() => void) | null {
  const label = gutter?.querySelector(".row-num");
  const status = gutter?.querySelector(".status-btn");
  const more = gutter?.querySelector(".row-more");
  const menu = gutter?.querySelector(".row-menu");
  // why: a local renumber closes an open menu by replacing the gutter, while a co-writer's edit leaves it open
  if (!label || !status || !more || !menu || !peer && !menu.hasAttribute("hidden")) return null;
  return () => {
    setTextIfChanged(label, short);
    status.setAttribute("aria-label", "Beat " + num + " status: " + st.label + ". Change status");
    more.setAttribute("aria-label", "Beat " + num + " actions");
    menu.setAttribute("aria-label", "Beat " + num);
  };
}

export function replaceRowMeta(gutter: Element | null, meta: string): void {
  gutter?.querySelector(":scope > .row-meta")?.remove();
  gutter?.insertAdjacentHTML("beforeend", meta);
}

export function rowGutterHtml(row: { readonly id: string }, { st, num, short, meta }: GutterParts): string {
  const lamp ='<span class="status-dot ' + st.cls + '" aria-hidden="true">' +
    (st.id === "shot" ? STATUS_CHECK_SVG : '') + '</span><span class="status-word">' + escapeHtml(st.label) + '</span>';
  const head = '<div class="row-head" data-action="drag-grip" data-id="' + row.id + '" title="Drag to reorder">' +
        '<span class="row-num">' + short + '</span><span class="row-start"></span>' +
      '</div>';
  const controls = '<button class="status-btn" type="button" data-action="cycle-status" data-id="' + row.id +
        '" title="' + escapeHtml(st.label) + ' — click to change" aria-label="Beat ' + num + ' status: ' +
        escapeHtml(st.label) + '. Change status">' + lamp + '</button>' +
      '<div class="row-tools">' +
        '<span class="row-grip" data-action="drag-grip" data-id="' + row.id + '" title="Drag to move this beat" aria-hidden="true">' +
          '<svg aria-hidden="true"><use href="#i-grip"/></svg></span>' +
        '<div class="row-menu-wrap">' +
          '<button class="row-more" type="button" data-action="row-menu" data-id="' + row.id +
            '" aria-haspopup="menu" aria-expanded="false" aria-label="Beat ' + num + ' actions" title="Move, insert or delete this beat">' +
            '<svg aria-hidden="true"><use href="#i-more"/></svg></button>' +
          '<div class="row-menu" role="menu" aria-label="Beat ' + num + '" hidden></div>' +
        '</div>' +
      '</div>';
  return (
    '<div class="gutter">' +
      head +
      '<div class="row-controls">' + controls + '</div>' +
      meta +
    '</div>'
  );
}
