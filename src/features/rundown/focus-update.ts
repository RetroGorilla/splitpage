import { ROW_STATUSES, rowStatus } from "../../core/production/looks.ts";
import { escapeHtml } from "../../core/document/text-policy.ts";
import { patchRundownBlock } from "./blocks.ts";
import type { RundownBlockEntry } from "./blocks.ts";
import { tenth } from "./ticks.ts";

type SegmentStatus = NonNullable<ReturnType<typeof rowStatus>>;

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

export function rundownTabStop(blocksEl: HTMLElement, rowIndex: ReadonlyMap<string, number>, at: number, last?: HTMLElement): number {
  if (blocksEl.contains(document.activeElement)) {
    const keyed = last?.getAttribute("tabindex") === "0" ? last : blocksEl.querySelector('.rd-block[tabindex="0"]');
    const keyedAt = rowIndex.get(keyed?.getAttribute("data-row") ?? "") ?? -1;
    if (keyedAt !== -1) return keyedAt;
  }
  return at !== -1 ? at : 0;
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

  const tabAt = rundownTabStop(blocksEl, state.rowIndex, at, els[state.base.tabStop]);
  for (const idx of new Set([prev, at, state.base.tabStop, tabAt])) {
    const el = els[idx];
    const was = state.blockViews[idx];
    if (!el || !was) continue;
    const nextView: RundownBlockEntry = { ...was, current: idx === at, tabStop: idx === tabAt };
    patchRundownBlock(el, was, nextView);
    state.blockViews[idx] = nextView;
  }
  state.base.current = at;
  state.base.tabStop = tabAt;
  placeRundownPlayhead(strip, state, at);
  return true;
}
