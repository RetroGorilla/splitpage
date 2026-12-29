import { ROW_STATUSES, rowStatus } from "../../core/production/looks.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { tenth } from "./ticks.ts";

type SegmentStatus = NonNullable<ReturnType<typeof rowStatus>>;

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

export interface RundownSegmentSpec {
  readonly left: number;
  readonly width: number;
}

export interface RundownFocusTarget {
  readonly minimized: boolean;
  readonly currentRowId: string | null;
  readonly rowIndex: ReadonlyMap<string, number>;
  readonly blockViews: RundownBlockEntry[];
  lastSegmentsHtml: string;
  segmentEls: HTMLElement[];
  segmentCurrent: number;
  readonly base: {
    readonly blocks: readonly { readonly left: number }[];
    readonly X: readonly number[] | null;
    readonly n: number;
    readonly W: number;
    readonly els: readonly HTMLElement[];
    current: number;
    tabStop: number;
  };
  readonly lens: { readonly Z: readonly number[] | null };
}

function segmentBaseHtml(status: unknown, b: RundownSegmentSpec): string {
  const st = rowStatus(status) || ROW_STATUSES[0] as SegmentStatus;
  return '<span class="rd-seg is-' + escapeHtml(st.id) +
    '" style="left:' + b.left + 'px;width:' + b.width + 'px"></span>';
}

export function updateSegmentCurrent(
  segmentEls: readonly HTMLElement[],
  prev: number,
  next: number
): number {
  if (prev !== next) {
    if (prev >= 0) segmentEls[prev]?.classList.remove("is-current");
    if (next >= 0) segmentEls[next]?.classList.add("is-current");
  }
  return next;
}

export function paintRundownSegments(
  blocksEl: HTMLElement,
  rows: readonly { readonly id: string; readonly status?: unknown }[],
  blocks: readonly RundownSegmentSpec[],
  currentAt: number,
  state: Pick<RundownFocusTarget, "lastSegmentsHtml" | "segmentEls" | "segmentCurrent">,
  onRebuilt: () => void
): void {
  const baseHtml = blocks.map((b, i) => segmentBaseHtml(rows[i]?.status, b)).join("");
  const intact = state.segmentEls.length === rows.length &&
    blocksEl.childElementCount === rows.length &&
    state.segmentEls.every((el) => el.parentNode === blocksEl);
  if (intact && baseHtml === state.lastSegmentsHtml) {
    state.segmentCurrent = updateSegmentCurrent(state.segmentEls, state.segmentCurrent, currentAt);
    return;
  }
  blocksEl.innerHTML = baseHtml;
  state.lastSegmentsHtml = baseHtml;
  state.segmentEls = Array.from(blocksEl.children) as HTMLElement[];
  state.segmentCurrent = updateSegmentCurrent(state.segmentEls, -1, currentAt);
  onRebuilt();
}

export function placeRundownPlayhead(strip: HTMLElement, state: Pick<RundownFocusTarget, "base" | "lens">, at: number): void {
  const playhead = strip.querySelector<HTMLElement>(".rundown-playhead");
  if (!playhead) return;
  if (at === -1) {
    playhead.hidden = true;
    return;
  }
  const Z = state.lens.Z;
  if (Z && state.base.X && Z.length === state.base.X.length) {
    const ph = tenth((Z[at] as number) - 1);
    playhead.style.left = ph + "px";
    playhead.hidden = ph < -1 || ph > state.base.W;
    return;
  }
  const block = state.base.blocks[at];
  playhead.hidden = !block;
  if (block) playhead.style.left = tenth(block.left - 1) + "px";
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

export function brollTicksHtml(n: number): string {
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

export function blockLabel(v: RundownBlockEntry): string {
  return "Beat " + v.number + ", " + v.length + ", " + v.statusLabel.toLowerCase() + (v.current ? " — current beat" : "");
}

export function blockTitle(v: RundownBlockEntry): string {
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
}

export function stepRundownKeyFocus(fromEl: HTMLElement, toEl: HTMLElement, state: Pick<RundownFocusTarget, "blockViews" | "base">): void {
  fromEl.tabIndex = -1;
  toEl.tabIndex = 0;
  const from = Number(fromEl.getAttribute("data-i"));
  const to = Number(toEl.getAttribute("data-i"));
  if (state.blockViews[from]) state.blockViews[from] = { ...state.blockViews[from] as RundownBlockEntry, tabStop: false };
  if (state.blockViews[to]) state.blockViews[to] = { ...state.blockViews[to] as RundownBlockEntry, tabStop: true };
  state.base.tabStop = to;
  toEl.focus();
}

export function updateRundownFocusInPlace(
  strip: HTMLElement,
  rows: readonly { readonly id: string }[],
  state: RundownFocusTarget
): boolean {
  const blocksEl = strip.querySelector<HTMLElement>(".rundown-blocks");
  if (!blocksEl || strip.hidden || state.base.n !== rows.length || state.base.blocks.length !== rows.length || blocksEl.childElementCount !== rows.length) {
    return false;
  }
  const id = state.currentRowId;
  const at = id ? (state.rowIndex.get(id) ?? -1) : -1;
  if (at === -1 && id && rows.some((r) => r.id === id)) return false;
  if (at !== -1 && (rows[at] as { readonly id: string }).id !== id) return false;
  const prev = state.base.current;
  if (prev >= rows.length) return false;

  if (state.minimized) {
    const segs = state.segmentEls;
    if (segs.length !== rows.length) return false;
    if (rows.length > 0 && segs[0]?.parentNode !== blocksEl) return false;
    if (prev >= 0 && segs[prev]?.parentNode !== blocksEl) return false;
    if (at >= 0 && segs[at]?.parentNode !== blocksEl) return false;
    state.segmentCurrent = updateSegmentCurrent(segs, state.segmentCurrent, at);
    state.base.current = at;
    placeRundownPlayhead(strip, state, at);
    return true;
  }

  const els = state.base.els;
  if (state.blockViews.length !== rows.length || els.length !== rows.length) return false;
  if (rows.length > 0 && els[0]?.parentNode !== blocksEl) return false;
  if (prev >= 0 && els[prev]?.parentNode !== blocksEl) return false;
  if (at >= 0 && els[at]?.parentNode !== blocksEl) return false;

  const prevTab = state.base.tabStop;
  const inStrip = blocksEl.contains(document.activeElement);
  let tabAt: number;
  if (inStrip) {
    if (prevTab >= 0 && prevTab < els.length && els[prevTab]?.getAttribute("tabindex") === "0") tabAt = prevTab;
    else {
      const keyed = blocksEl.querySelector('.rd-block[tabindex="0"]')?.getAttribute("data-row");
      const keyedAt = keyed ? (state.rowIndex.get(keyed) ?? -1) : -1;
      tabAt = keyedAt !== -1 ? keyedAt : (at !== -1 ? at : 0);
    }
  } else {
    tabAt = at !== -1 ? at : 0;
  }
  const touched = new Set<number>();
  if (prev >= 0) touched.add(prev);
  if (at >= 0) touched.add(at);
  if (prevTab >= 0 && prevTab < els.length) touched.add(prevTab);
  if (tabAt >= 0 && tabAt < els.length) touched.add(tabAt);
  for (const idx of touched) {
    const el = els[idx];
    const was = state.blockViews[idx];
    if (!el || !was) continue;
    const nextView: RundownBlockEntry = { ...was, current: idx === at, tabStop: idx === tabAt };
    patchRundownBlock(el, was, nextView);
    const stop = nextView.tabStop ? "0" : "-1";
    if (el.getAttribute("tabindex") !== stop) el.setAttribute("tabindex", stop);
    state.blockViews[idx] = nextView;
  }
  state.base.current = at;
  state.base.tabStop = tabAt;
  placeRundownPlayhead(strip, state, at);
  return true;
}
