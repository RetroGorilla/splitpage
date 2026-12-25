import { formatDuration } from "../../core/production/timing.ts";

type TickTimeMap = (seconds: number) => number;
type TickStep = readonly [number, number];
export type RundownTick = { seconds: number; x: number; major: boolean; label: string };

const TICK_STEPS: readonly TickStep[] = [
  [5, 15], [10, 30], [15, 60], [30, 120], [60, 300], [120, 600], [300, 1800], [600, 3600],
  [1800, 7200], [3600, 21600], [10800, 43200], [21600, 86400]
];
const LABEL_MIN_GAP_PX = 56;
const TICK_MIN_GAP_PX = 6;
const LABEL_ROOM_PX = 34;

export function tenth(v: number): number { return Math.round(v * 10) / 10; }

function tickStepFits(step: TickStep, pxPerSecond: number): boolean {
  return step[1] * pxPerSecond >= LABEL_MIN_GAP_PX && step[0] * pxPerSecond >= TICK_MIN_GAP_PX;
}

function tickStep(pxPerSecond: number): TickStep {
  for (const step of TICK_STEPS) if (tickStepFits(step, pxPerSecond)) return step;
  let step = TICK_STEPS[TICK_STEPS.length - 1] as TickStep;
  while (!tickStepFits(step, pxPerSecond)) step = [step[0] * 2, step[1] * 2];
  return step;
}

function nextTickStep(step: TickStep): TickStep {
  const i = TICK_STEPS.indexOf(step);
  if (i >= 0 && i + 1 < TICK_STEPS.length) return TICK_STEPS[i + 1] as TickStep;
  return [step[0] * 2, step[1] * 2];
}

function majorLabelsFit(
  step: TickStep,
  spanSeconds: number,
  pxPerSecond: number,
  widthPx: number,
  timeX?: TickTimeMap | null
): boolean {
  let prev = -Infinity;
  for (let s = 0; s <= spanSeconds; s += step[1]) {
    const x = typeof timeX === "function" ? tenth(timeX(s)) : Math.round(s * pxPerSecond);
    if (x + LABEL_ROOM_PX > widthPx) break;
    if (x - prev < LABEL_MIN_GAP_PX) return false;
    prev = x;
  }
  return true;
}

export function rundownTicks(spanSeconds: number, pxPerSecond: number, widthPx: number, timeX?: TickTimeMap | null): RundownTick[] {
  if (!(pxPerSecond > 0)) return [];
  let step = tickStep(pxPerSecond);
  while (!majorLabelsFit(step, spanSeconds, pxPerSecond, widthPx, timeX)) step = nextTickStep(step);
  const out: RundownTick[] = [];
  for (let s = 0; s <= spanSeconds; s += step[0]) {
    const x = typeof timeX === "function" ? tenth(timeX(s)) : Math.round(s * pxPerSecond);
    const major = s % step[1] === 0;
    const label = major && x + LABEL_ROOM_PX <= widthPx ? formatDuration(s) : "";
    out.push({ seconds: s, x: x, major: major, label: label });
  }
  return out;
}
