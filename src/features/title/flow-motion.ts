import type { FlowStep } from "../../application/workspace.ts";
import { cancelGlide, glideIn } from "../common/glide.ts";
import type { GlideMotion } from "../common/glide.ts";

export const FLOW_STEP_ORDER: Readonly<Record<FlowStep, number>> = Object.freeze({ write: 0, split: 1, production: 2, post: 3 });

const STAGE_ID = "flow-stage";
const STAGE_SHIFT = 16;

const STAGE_TARGETS: Readonly<Record<FlowStep, readonly string[]>> = Object.freeze({
  write: ["#writer .writer-scroll"],
  split: ["#rows", ".col-head"],
  production: ["#workspace .sheet-split"],
  post: ["#workspace .sheet-split"]
});

const SHEET_TABS = "#workspace .sheet-tabs";

function stage(shift: number, from: number): GlideMotion {
  return { id: STAGE_ID, shift, from, duration: 210, reducedFrom: 0.7, reducedDuration: 100 };
}

const TABS_SETTLE: GlideMotion = { id: STAGE_ID, shift: 0, from: 0.45, duration: 160, reducedFrom: 0.7, reducedDuration: 100 };

function everyTarget(document: Document): Element[] {
  const selectors = new Set([...Object.values(STAGE_TARGETS).flat(), SHEET_TABS]);
  return [...selectors].flatMap((selector) => [...document.querySelectorAll(selector)]);
}

export function enterFlowStep(window: Window, from: FlowStep, to: FlowStep): void {
  const document = window.document;
  for (const target of everyTarget(document)) cancelGlide(target, STAGE_ID);
  const dir = Math.sign(FLOW_STEP_ORDER[to] - FLOW_STEP_ORDER[from]);
  // why: the writer already fades in through styles-fade.css, so its scroll only slides
  const opacity = to === "write" ? 1 : 0;
  for (const selector of STAGE_TARGETS[to]) glideIn(window, document.querySelector(selector), stage(dir * STAGE_SHIFT, opacity));
  const workspaces = (from === "production" || from === "post") && (to === "production" || to === "post");
  if (workspaces) glideIn(window, document.querySelector(SHEET_TABS), TABS_SETTLE);
}
