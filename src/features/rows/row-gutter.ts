import { escapeHtml } from "../../core/document/text-policy.ts";
import { ROW_STATUSES, rowStatus } from "../../core/production/looks.ts";
import { formatTimestampAbsolute } from "../../../shared/clock.ts";
import { formatEditAge } from "../common/comment-time.ts";

type Look = NonNullable<ReturnType<typeof rowStatus>>;

export interface GutterParts {
  readonly st: Look;
  readonly num: string;
  readonly short: string;
  readonly meta: string;
}

interface GutterRow {
  readonly [key: string]: unknown;
}

const STATUS_CHECK_SVG =
  '<svg class="status-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function rowMetaHtml(row: GutterRow, colour: string, clock: Parameters<typeof formatEditAge>[1]): string {
  if (!row["updatedBy"]) return "";
  const when = formatTimestampAbsolute(row["updatedAt"], clock);
  return '<div class="row-meta" title="' + escapeHtml("Edited by " + String(row["updatedBy"]) + (when ? " on " + when : "")) + '">' +
    '<span class="row-meta-who"><span class="person-dot" style="--person:' + colour +
    '" aria-hidden="true"></span>' + escapeHtml(formatEditAge(row["updatedAt"], clock)) + '</span></div>';
}

export function gutterParts(row: GutterRow,
  beat: { readonly full: string; readonly number: number | string; readonly scene: { readonly letter: string } } | undefined,
  colour: string, clock: Parameters<typeof formatEditAge>[1]): GutterParts {
  const st = (rowStatus(row["status"] as Parameters<typeof rowStatus>[0]) || ROW_STATUSES[0]) as Look;
  const num = beat?.full ?? "";
  return { st, num, short: beat ? beat.scene.letter + beat.number : "", meta: rowMetaHtml(row, colour, clock) };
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
