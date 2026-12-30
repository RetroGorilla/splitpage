import { escapeHtml } from "../../core/document/text-policy.ts";
import { tenth } from "./ticks.ts";

export interface RundownBlockEntry {
  readonly id: string;
  readonly status: string;
  readonly statusLabel: string;
  readonly number: string;
  readonly short: string;
  readonly length: string;
  readonly snippet: string;
  readonly brolls: number;
  readonly current: boolean;
  readonly tabStop: boolean;
}

const CHECK_SVG ='<svg class="rd-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

export function blockHtml(v: RundownBlockEntry, b: { readonly index: number; readonly left: number; readonly width: number }): string {
  return '<button type="button" class="rd-block is-' + escapeHtml(v.status) + (v.current ? ' is-current' : '') +
    '" data-row="' + escapeHtml(v.id) + '" data-i="' + b.index + '" tabindex="' + (v.tabStop ? '0' : '-1') + '"' +
    (v.current ? ' aria-current="true"' : '') +
    ' style="left:' + b.left + 'px;width:' + b.width + 'px" aria-label="' + escapeHtml(blockLabel(v)) +
    '" title="' + escapeHtml(blockTitle(v)) + '">' +
    '<span class="rd-in"><span class="rd-num">' + v.short + '</span>' +
    (v.status === "shot" ? CHECK_SVG : '') +
    '<span class="rd-len">' + v.length + '</span>' +
    '<span class="rd-stat">' + escapeHtml(v.statusLabel) + '</span>' +
    (v.snippet ? '<span class="rd-snip">' + escapeHtml(v.snippet) + '</span>' : '') +
    '</span>' + brollTicksHtml(v.brolls) +
    '</button>';
}

function sameContent(a: RundownBlockEntry, b: RundownBlockEntry): boolean {
  return a.status === b.status && a.statusLabel === b.statusLabel && a.snippet === b.snippet && a.brolls === b.brolls;
}

export function sameView(a: RundownBlockEntry, b: RundownBlockEntry): boolean {
  return sameContent(a, b) && a.id === b.id && a.number === b.number && a.short === b.short && a.length === b.length &&
    a.current === b.current && a.tabStop === b.tabStop;
}

export function keptBlocks(was: readonly RundownBlockEntry[], views: readonly RundownBlockEntry[]): number[] | null {
  const at = new Map(was.map((v, i) => [v.id, i]));
  let last = -1, survivors = 0, reused = 0;
  const kept: number[] = [];
  for (const v of views) {
    const i = at.get(v.id) ?? -1;
    if (i !== -1) {
      if (i <= last) return null;
      last = i;
      survivors++;
    }
    const keep = i !== -1 && sameContent(was[i] as RundownBlockEntry, v);
    if (keep) reused++;
    kept.push(keep ? i : -1);
  }
  return reused * 2 < views.length || survivors * 2 < was.length ? null : kept;
}

function brollTicksHtml(n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) {
    out += '<span class="rd-broll" style="left:calc(' + tenth((i + 1) / (n + 1) * 100) + '% - 1px)"></span>';
  }
  return out;
}

export function patchRundownVisual(el: HTMLElement, was: RundownBlockEntry, snippet: string, brolls: number): RundownBlockEntry {
  if (snippet === was.snippet && brolls === was.brolls) return was;
  if (snippet !== was.snippet) {
    const label = el.querySelector(".rd-snip");
    if (!snippet) label?.remove();
    else if (label) label.textContent = snippet;
    else el.querySelector(".rd-in")?.insertAdjacentHTML("beforeend", '<span class="rd-snip">' + escapeHtml(snippet) + '</span>');
  }
  if (brolls !== was.brolls) {
    el.querySelectorAll(".rd-broll").forEach(tick => tick.remove());
    el.insertAdjacentHTML("beforeend", brollTicksHtml(brolls));
  }
  return { ...was, snippet, brolls };
}

function blockLabel(v: RundownBlockEntry): string {
  return "Beat " + v.number + ", " + v.length + ", " + v.statusLabel.toLowerCase() + (v.current ? " — current beat" : "");
}

function blockTitle(v: RundownBlockEntry): string {
  return "Beat " + v.number + " · " + v.length + " · " + v.statusLabel;
}

export function patchRundownBlock(el: HTMLElement, was: RundownBlockEntry, v: RundownBlockEntry): void {
  if (was.short !== v.short) (el.querySelector(".rd-num") as Element).textContent = v.short;
  if (was.length !== v.length) (el.querySelector(".rd-len") as Element).textContent = v.length;
  if (was.current !== v.current) {
    el.classList.toggle("is-current", v.current);
    if (v.current) el.setAttribute("aria-current", "true");
    else el.removeAttribute("aria-current");
  }
  if (was.number !== v.number || was.length !== v.length) el.title = blockTitle(v);
  if (was.number !== v.number || was.length !== v.length || was.current !== v.current) el.setAttribute("aria-label", blockLabel(v));
  const stop = v.tabStop ? "0" : "-1";
  if (el.getAttribute("tabindex") !== stop) el.setAttribute("tabindex", stop);
}
